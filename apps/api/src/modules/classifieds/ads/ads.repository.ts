import { prisma } from '../../../config/prisma';
import { getPaginationParams } from '../../../shared/http/pagination';
import { analyzeSearchQuery } from '../../../shared/search/searchQueryIntelligence';
import { AdStatus, Prisma } from '@prisma/client';
import { CreateAdInput, UpdateAdInput, GetAdsQuery, AdSortField } from './ads.validation';
import { MAX_IMAGES_PER_ENTITY } from '../../../config/limits';
import { BadRequestError } from '../../../shared/errors/BadRequestError';

export type AdWithAuthor = Prisma.AdGetPayload<{
  include: {
    user: { select: { id: true; name: true; city: true; avatarUrl: true } };
    category: { select: { id: true; name: true; nameAr: true } };
  };
}>;

/** Detail-only projection joins public-owner security state without extra reads. */
export const adPublicDetailWithRelations = {
  user: { select: { id: true, name: true, city: true, avatarUrl: true, isActive: true } },
  category: { select: { id: true, name: true, nameAr: true } },
  sellerProfile: {
    select: {
      verified: true, averageRating: true, totalRatings: true, suspended: true,
      user: { select: { isActive: true } },
    },
  },
  store: { select: { id: true, name: true, slug: true, logoUrl: true, status: true } },
} satisfies Prisma.AdInclude;

export type AdPublicDetail = Prisma.AdGetPayload<{ include: typeof adPublicDetailWithRelations }>;

const adWithRelations = {
  user: { select: { id: true, name: true, city: true, avatarUrl: true } },
  category: { select: { id: true, name: true, nameAr: true } },
  // UX trust-on-card: lightweight seller signals for AdCard (not full profile).
  sellerProfile: {
    select: {
      verified: true,
      averageRating: true,
      totalRatings: true,
    },
  },
  store: {
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      status: true,
    },
  },
} as const;

// PERF FIX (audit finding #3): list endpoints (findMany, findManyByUserId,
// findRelated) previously used `include: adWithRelations`, which adds
// relations but does NOT restrict Ad's own scalar columns — so the full
// `description` text (often the largest field on the row) was serialized
// for every ad in every page of results, even though the frontend's
// AdListItem = Omit<Ad, 'description'> never reads it. That's dead weight
// over the wire on every list/search/my-ads/related-ads response, which
// matters most exactly when it hurts most: slow/metered connections.
// `findById` (single ad detail page) still uses adWithRelations below,
// since that view legitimately needs the full description.
export type AdListRow = Omit<AdWithAuthor, 'description'>;

const adListSelect = {
  id: true,
  title: true,
  price: true,
  images: true,
  city: true,
  // TRACK-NEARBY-SEARCH: adListSelect must stay a superset of
  // AdWithAuthor's scalars (see viewsAtLastReport's comment above) —
  // added the moment these two columns landed on the Ad model.
  latitude: true,
  longitude: true,
  condition: true,
  isNegotiable: true,
  status: true,
  expiresAt: true,
  expirationNotifiedAt: true,
  views: true,
  // Added alongside the viewsAtLastReport migration: adListSelect is an
  // explicit column allowlist, and AdListRow is derived from
  // AdWithAuthor (a full-model Prisma.AdGetPayload via `include`, which
  // — unlike `select` — doesn't restrict scalar columns). Every new
  // scalar added to the Ad model therefore has to be added here too,
  // or TS correctly fails the build the moment the model gains one
  // (found by the build after the viewsAtLastReport migration). This
  // field isn't needed by the frontend list view; it's included solely
  // to keep this select's shape a superset of AdWithAuthor's scalars.
  viewsAtLastReport: true,
  isFeatured: true,
  isPinned: true,
  pinnedByAdmin: true,
  // Fraud detection (item 12): same "adListSelect must be a superset
  // of AdWithAuthor's scalars" rule as viewsAtLastReport's own comment
  // above — added the moment these two columns landed on the Ad model.
  riskScore: true,
  flaggedForReview: true,
  createdAt: true,
  updatedAt: true,
  userId: true,
  categoryId: true,
  sellerProfileId: true,
  storeId: true,
  // keep adListSelect a superset of Ad scalars
  // (same rule as viewsAtLastReport / riskScore). Internal field; list UI
  // does not display it.
  offlineOperationId: true,
  user: { select: { id: true, name: true, city: true, avatarUrl: true } },
  category: { select: { id: true, name: true, nameAr: true } },
  // UX trust-on-card: lightweight seller signals for AdCard (not full profile).
  sellerProfile: {
    select: {
      verified: true,
      averageRating: true,
      totalRatings: true,
    },
  },
  store: {
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      status: true,
    },
  },
} as const;

// L-3 (audit fix): built from Record<AdSortField, ...> instead of the
// old inline ternary chain (sortBy === 'price' ? ... : sortBy === 'views'
// ? ... : default). A Record keyed by the full AdSortField union means
// TypeScript itself rejects this file at compile time if AD_SORT_FIELDS
// in ads.validation.ts ever gains a value with no matching entry here —
// the exact "forgot to update the raw-SQL path" drift the audit flagged
// (previously only the ORM path's `{ [sortBy]: sortOrder }` picked up
// new fields automatically, and a forgotten raw-SQL branch fell back to
// createdAt silently, not a build error). Prisma.raw is still needed
// because column names can't be parameterized as query values.
const AD_SORT_COLUMN_SQL: Record<AdSortField, Prisma.Sql> = {
  createdAt: Prisma.raw('"createdAt"'),
  price: Prisma.raw('"price"'),
  views: Prisma.raw('"views"'),
};

export const adsRepository = {
  // sellerProfileId: passed by ads.service.ts's createAd once the caller
  // is confirmed to have a SellerProfile — see sellers.service.ts's
  // ensureSellerProfileForAdCreation. userId (above) remains the sole
  // source of truth for ownership/permission checks; this is a stats-only
  // reference (see seller-profile-design.md §2).
  create: async (
    userId: string,
    data: CreateAdInput,
    images: string[],
    sellerProfileId: string
  ): Promise<AdWithAuthor> =>
    prisma.ad.create({
      data: {
        ...data,
        userId,
        images,
        sellerProfileId,
        expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
      },
      include: adWithRelations,
    }),

  // used to enforce MAX_ADS_PER_USER before creating a
  // new ad. Counts ACTIVE only — SOLD/DELETED ads don't count against
  // the cap, so a user can always free up a slot by marking an old ad
  // sold or deleting it rather than being permanently stuck at the limit.
  // Uses the existing [userId, status] composite index — O(log n) lookup,
  // not a table scan.
  countActiveByUserId: async (userId: string): Promise<number> =>
    prisma.ad.count({ where: { userId, status: AdStatus.ACTIVE } }),

  findMany: async (query: GetAdsQuery): Promise<{ ads: AdListRow[]; total: number }> => {
    const {
      page = 1,
      limit = 20,
      city,
      categoryId,
      search,
      minPrice,
      maxPrice,
      condition,
      isFeatured,
      storeId,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query as typeof query & { storeId?: string };
    const { skip, take } = getPaginationParams(page, limit);

    if (search) {
      // SEARCH-INTEL-01: expand synonyms / dialect / light morphology
      // into to_tsquery OR-groups (same helper as unified search).
      const { tsQueryString } = analyzeSearchQuery(search);
      // BUGFIX (search 500 on punctuation-only input): when the analyzer
      // returns no tsQueryString (every token was a stop word or, the
      // dangerous case, every token sanitized to nothing, e.g.
      // search="!!!" / "&&&" / "(:*"), the previous `?? search` fallback
      // fed the RAW user text straight into to_tsquery. Those characters
      // are tsquery operators, so Postgres raised 42601 "syntax error in
      // tsquery" and the request surfaced as an unhandled 500. The
      // fallback now uses plainto_tsquery, which accepts arbitrary text
      // (it never throws; punctuation is ignored) and preserves the
      // intended "search literally for the stop word" behavior for the
      // stop-words-only case. A punctuation-only query simply matches
      // nothing instead of 500ing.
      const tsQuerySql = tsQueryString
        ? Prisma.sql`to_tsquery('simple', arabic_normalize(${tsQueryString}))`
        : Prisma.sql`plainto_tsquery('simple', arabic_normalize(${search}))`;
      const whereParts: Prisma.Sql[] = [
        Prisma.sql`"status" = 'ACTIVE'::"AdStatus"`,
        Prisma.sql`"flaggedForReview" = false`,
        // AUDIT-FIX (ads-feature review): the SEC-(see the
        // plain where-clause branch further down) hides ads from
        // suspended sellers via `sellerProfile: { suspended: false }` —
        // but that's an ORM relation filter, which this branch (raw SQL,
        // used by both GET /ads?search= and GET /ads/search) never went
        // through, so a suspended seller's ads were still fully
        // searchable even after suspension. Same fix, raw-SQL form:
        // IN (SELECT id ...) excludes both suspended sellers' ads AND
        // (matching the ORM's null-relation behavior) with no
        // linked seller profile at all, keeping this branch's semantics
        // identical to the non-search branch rather than introducing a
        // second, slightly different definition of "hidden".
        Prisma.sql`"userId" IN (SELECT "id" FROM "users" WHERE "isActive" = true)`,
        Prisma.sql`"sellerProfileId" IN (
          SELECT sp."id" FROM "seller_profiles" sp
          INNER JOIN "users" owner ON owner."id" = sp."userId"
          WHERE sp."suspended" = false AND owner."isActive" = true
        )`,
        // AUDIT-FIX (store BLOCKED): store-published ads must leave public
        // search when the store is not ACTIVE (fraud/moderation), matching
        // products.repository.ts. Personal ads (storeId IS NULL) stay visible
        // unless the seller profile is suspended (filter above).
        Prisma.sql`(
          "storeId" IS NULL
          OR "storeId" IN (
            SELECT store."id"
            FROM "store_details" store
            INNER JOIN "seller_profiles" store_seller ON store_seller."id" = store."sellerProfileId"
            INNER JOIN "users" store_owner ON store_owner."id" = store_seller."userId"
            WHERE store."status" = 'ACTIVE'
              AND store_seller."suspended" = false
              AND store_owner."isActive" = true
          )
        )`,
        // + SEARCH-INTEL-01: arabic_normalize on both
        // sides; to_tsquery carries synonym OR-groups from analyzeSearchQuery.
        Prisma.sql`(
          setweight(to_tsvector('simple', arabic_normalize(coalesce("title", ''))), 'A') ||
          setweight(to_tsvector('simple', arabic_normalize(coalesce("description", ''))), 'B')
        ) @@ ${tsQuerySql}`,
      ];

      // city ILIKE '%value%' can never use the existing
      // [status, city] B-tree index — a leading wildcard forces a full
      // scan of every ACTIVE row regardless of how many rows match
      // status alone. The frontend only ever sends city as an exact
      // value from a 10-city <select> (lib/constants.ts CITIES),
      // never free text, so there's no free-text-search reason to pay
      // that cost — an exact match hits the index directly.
      if (city) whereParts.push(Prisma.sql`"city" = ${city}`);
      if (categoryId) whereParts.push(Prisma.sql`"categoryId" = ${categoryId}`);
      if (storeId) whereParts.push(Prisma.sql`"storeId" = ${storeId}`);
      if (condition) whereParts.push(Prisma.sql`"condition" = ${condition}::"AdCondition"`);
      if (minPrice !== undefined) whereParts.push(Prisma.sql`"price" >= ${minPrice}`);
      if (maxPrice !== undefined) whereParts.push(Prisma.sql`"price" <= ${maxPrice}`);
      // same param, search-branch side — see the plain
      // where-clause branch below for the full rationale.
      if (isFeatured !== undefined) whereParts.push(Prisma.sql`"isFeatured" = ${isFeatured}`);

      const whereSql = Prisma.sql`WHERE ${Prisma.join(whereParts, ' AND ')}`;
      // (previously): 'views' became a valid sortBy value in
      // ads.validation.ts, the silent createdAt fallback for it.
      // L-3 (audit fix, this pass): sortColumn now comes from
      // AD_SORT_COLUMN_SQL, a Record<AdSortField, Sql> defined above from
      // the same AD_SORT_FIELDS enum ads.validation.ts uses for sortBy —
      // so this can no longer independently drift the way the H-1 bug
      // happened in the first place. sortBy is already validated
      // upstream (Zod enum), so the lookup below is exhaustive by
      // construction; no default branch to silently fall through.
      const sortColumn = AD_SORT_COLUMN_SQL[sortBy];
      const sortDirection = sortOrder === 'asc' ? Prisma.raw('ASC') : Prisma.raw('DESC');

      const [idRows, countRows] = await Promise.all([
        prisma.$queryRaw<{ id: string }[]>`
          SELECT "id"
          FROM "ads"
          ${whereSql}
          ORDER BY "isPinned" DESC, "isFeatured" DESC, ${sortColumn} ${sortDirection}
          OFFSET ${skip}
          LIMIT ${take}
        `,
        prisma.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*)::bigint AS count
          FROM "ads"
          ${whereSql}
        `,
      ]);

      const ids = idRows.map(row => row.id);
      if (ids.length === 0) {
        return { ads: [], total: Number(countRows[0]?.count ?? 0) };
      }

      const ads = await prisma.ad.findMany({
        where: { id: { in: ids } },
        select: adListSelect,
      });
      const adsById = new Map(ads.map(ad => [ad.id, ad]));

      return {
        ads: ids.flatMap(id => {
          const ad = adsById.get(id);
          return ad ? [ad] : [];
        }),
        total: Number(countRows[0]?.count ?? 0),
      };
    }

    const where: Prisma.AdWhereInput = {
      status: AdStatus.ACTIVE,
      flaggedForReview: false,
      ...(storeId ? { storeId } : {}),
      // SEC-FIX: same gap as products.repository.ts's findMany — an
      // admin suspending a seller only ever blocked that seller from
      // *creating* new ads (see ads.service.ts's ForbiddenError check
      // on create), never removed their already-published ads from
      // public listings. sellerProfile here is Ad's direct belongs-to
      // relation (Ad.sellerProfileId), not a nested chain like
      // products' store.sellerProfile, so this is a single relation
      // filter rather than two.
      user: { isActive: true },
      sellerProfile: { suspended: false, user: { isActive: true } },
      // AUDIT-FIX (store BLOCKED): hide store ads when store is not ACTIVE.
      // Personal ads (no store) keep using sellerProfile.suspended only.
      AND: [
        {
          OR: [
            { storeId: null },
            { store: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } } } },
          ],
        },
      ],
      // exact match, not contains — see the identical fix
      // in the search-branch above for why this is safe (city
      // list from the frontend) and why contains defeats the
      // [status, city] index.
      ...(city && { city }),
      ...(categoryId && { categoryId }),
      ...(condition && { condition }),
      // previously there was no server-side way to ask for
      // only featured ads — FeaturedAds.tsx (frontend) fetched a
      // page of the default-sorted list (which already sorts isPinned
      // DESC, isFeatured DESC — see orderBy below) and filtered
      // isFeatured client-side. That broke once fewer than the page
      // size were actually featured: the featured ones could be pushed
      // past the fetched window by newer non-featured ads, or the
      // section could show nothing at all even though featured ads
      // existed elsewhere in the sorted list. Filtering here means the
      // count returned is always accurate regardless of how large the
      // marketplace grows.
      ...(isFeatured !== undefined && { isFeatured }),
      // the `search` branch above already returns
      // early via $queryRaw + to_tsvector full-text search, so this
      // where-clause (used only for the non-search list/filter path)
      // can never be reached with `search` truthy — removed the dead
      // `...(search && {...})` spread that previously lived here.
      ...((minPrice !== undefined || maxPrice !== undefined) && {
        price: {
          ...(minPrice !== undefined && { gte: minPrice }),
          ...(maxPrice !== undefined && { lte: maxPrice }),
        },
      }),
    };

    const orderBy: Prisma.AdOrderByWithRelationInput[] = [
      { isPinned: 'desc' },
      { isFeatured: 'desc' },
      { [sortBy]: sortOrder },
    ];

    // D-05: read-only batches don't need $transaction — use Promise.all instead
    const [ads, total] = await Promise.all([
      prisma.ad.findMany({ where, select: adListSelect, orderBy, skip, take }),
      prisma.ad.count({ where }),
    ]);

    return { ads, total };
  },

  findById: async (id: string): Promise<AdWithAuthor | null> =>
    prisma.ad.findUnique({ where: { id }, include: adWithRelations }),

  findPublicDetailById: (id: string): Promise<AdPublicDetail | null> =>
    prisma.ad.findUnique({ where: { id }, include: adPublicDetailWithRelations }),

  // (dashboard stats, superseded): DashboardStats.tsx
  // previously computed activeAds/soldAds/totalViews by fetching up to
  // 100 of the user's ads (getAdsSchema's own max page size) and
  // reducing them client-side — a seller with more than 100 ads still
  // got silently wrong numbers, just at a higher threshold than the
  // original bug (page-default 20) it replaced. This runs real
  // aggregations instead: groupBy for per-status counts (index-backed
  // by the existing [userId, status] composite index — same index
  // countActiveByUserId above already relies on) and a single SUM for
  // views, both scoped server-side to this user's non-deleted ads.
  // Correct at any ad count, one request, no page-size ceiling.
  getStatsByUserId: async (
    userId: string
  ): Promise<{ activeAds: number; soldAds: number; totalAds: number; totalViews: number }> => {
    // The status counts and lifetime view total share the same user/status
    // predicate. A single filtered aggregate avoids two concurrent pool
    // requests every time the seller dashboard loads.
    const rows = await prisma.$queryRaw<
      Array<{
        activeAds: bigint;
        soldAds: bigint;
        totalAds: bigint;
        totalViews: bigint | number | null;
      }>
    >`
      SELECT
        COUNT(*) FILTER (WHERE "status" = 'ACTIVE'::"AdStatus") AS "activeAds",
        COUNT(*) FILTER (WHERE "status" = 'SOLD'::"AdStatus") AS "soldAds",
        COUNT(*) AS "totalAds",
        COALESCE(SUM("views"), 0) AS "totalViews"
      FROM "ads"
      WHERE "userId" = ${userId}
        AND "status" <> 'DELETED'::"AdStatus"
    `;

    const row = rows[0];
    return {
      activeAds: Number(row?.activeAds ?? 0n),
      soldAds: Number(row?.soldAds ?? 0n),
      totalAds: Number(row?.totalAds ?? 0n),
      totalViews: Number(row?.totalViews ?? 0),
    };
  },

  findManyByUserId: async (
    userId: string,
    query: GetAdsQuery & { statusFilter?: AdStatus; personalOnly?: boolean; storeId?: string }
  ): Promise<{ ads: AdListRow[]; total: number }> => {
    const {
      page = 1,
      limit = 20,
      statusFilter,
      personalOnly,
      storeId,
    } = query as GetAdsQuery & {
      statusFilter?: AdStatus;
      personalOnly?: boolean;
      storeId?: string;
    };
    const { skip, take } = getPaginationParams(page, limit); // A-06
    // personalOnly: public seller profile — hide store-published ads
    // storeId: ads belonging to a store storefront
    const where: Prisma.AdWhereInput = {
      ...(storeId ? { storeId } : { userId }),
      ...(personalOnly && !storeId
        ? {
            storeId: null,
            user: { isActive: true },
            flaggedForReview: false,
            sellerProfile: { suspended: false, user: { isActive: true } },
          }
        : {}),
      status: statusFilter ? statusFilter : { not: AdStatus.DELETED },
    };

    // D-05: read-only, no transaction needed
    const [ads, total] = await Promise.all([
      prisma.ad.findMany({
        where,
        select: adListSelect,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      prisma.ad.count({ where }),
    ]);

    return { ads, total };
  },

  findRelated: async (
    adId: string,
    categoryId: string | null,
    city: string,
    limit = 6
  ): Promise<AdListRow[]> => {
    const where: Prisma.AdWhereInput = {
      id: { not: adId },
      status: AdStatus.ACTIVE,
      // AUDIT-FIX (ads-feature review): same SEC-findMany's plain
      // where-clause branch — a suspended seller's ads were still being
      // recommended in every other ad's "related ads" section, one of
      // the two gaps (alongside the search branch above) the SEC-FIX
      // comment on the non-search branch never actually covered.
      user: { isActive: true },
      sellerProfile: { suspended: false, user: { isActive: true } },
      AND: [
        {
          OR: [
            { storeId: null },
            { store: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } } } },
          ],
        },
      ],
      OR: [...(categoryId ? [{ categoryId }] : []), { city }],
    };
    return prisma.ad.findMany({
      where,
      select: adListSelect,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  },

  update: async (id: string, data: UpdateAdInput): Promise<AdWithAuthor> =>
    prisma.ad.update({ where: { id }, data, include: adWithRelations }),

  // D-02: atomic array append using PostgreSQL array_append via raw SQL
  // Eliminates the SELECT + UPDATE race condition.
  //
  // FIX (image ordering): the previous query unioned existing + new images
  // with no ORDER BY before LIMIT, so PostgreSQL was free to interleave them
  // unpredictably, and overflow could silently drop EXISTING images instead
  // of capping new ones. This version tags each image with its source
  // (0 = existing, 1 = new) and original position (via WITH ORDINALITY),
  // orders by (source, position) so existing images always come first in
  // their original order — new images fill remaining slots in upload order —
  // then re-aggregates with an explicit row number so the final array order
  // is deterministic rather than relying on unspecified aggregate behavior.
  addImages: async (
    id: string,
    newImages: string[],
    maxImages = MAX_IMAGES_PER_ENTITY,
    tx?: Prisma.TransactionClient
  ): Promise<AdWithAuthor> => {
    // Enforce the dynamic SQL bounds at the repository boundary. The number
    // of bound image placeholders is capped by MAX_IMAGES_PER_ENTITY; the
    // SQL LIMIT is separately capped by the validated safeMaxImages value.
    if (newImages.length > MAX_IMAGES_PER_ENTITY) {
      throw new BadRequestError(
        `A maximum of ${MAX_IMAGES_PER_ENTITY} images may be added at once.`,
        'TOO_MANY_IMAGES'
      );
    }
    if (newImages.length === 0) {
      return prisma.ad.findUniqueOrThrow({
        where: { id },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              city: true,
              avatarUrl: true,
            },
          },
          category: {
            select: {
              id: true,
              name: true,
              nameAr: true,
            },
          },
        },
      });
    }
    const safeMaxImages =
      Number.isInteger(maxImages) && maxImages > 0 && maxImages <= MAX_IMAGES_PER_ENTITY
        ? maxImages
        : MAX_IMAGES_PER_ENTITY;
    const placeholders = newImages.map((_, i) => `$${i + 2}`).join(', ');

    // RAWUNSAFE-SAFETY-NOTE-01: same pattern as service-listings —
    // only the placeholder COUNT is interpolated (bounded by
    // MAX_IMAGES_PER_ENTITY), all values are bound parameters.
    await (tx ?? prisma).$executeRawUnsafe(
      `UPDATE "ads"
       SET "images" = (
         SELECT array_agg(img ORDER BY rn)
         FROM (
           SELECT img, ROW_NUMBER() OVER (ORDER BY src, ord) AS rn
           FROM (
             SELECT img, ord, 0 AS src
             FROM unnest("images") WITH ORDINALITY AS t(img, ord)
             UNION ALL
             SELECT img, ord, 1 AS src
             FROM unnest(ARRAY[${placeholders}]::text[]) WITH ORDINALITY AS t(img, ord)
           ) combined
           ORDER BY src, ord
           LIMIT ${safeMaxImages}
         ) limited
       )
       WHERE "id" = $1`,
      id,
      ...newImages
    );

    const updated = await (tx ?? prisma).ad.findUniqueOrThrow({ where: { id }, include: adWithRelations });
    return updated;
  },

  // Append images and record the offline operation atomically. A committed
  // operation can be safely replayed after a lost response without attaching
  // the same uploaded URLs twice. The service serializes per-ad operations.
  addImagesWithOfflineOperation: async (
    id: string,
    userId: string,
    operationId: string,
    newImages: string[],
    tx?: Prisma.TransactionClient
  ): Promise<AdWithAuthor> => {
    const apply = async (db: Prisma.TransactionClient) => {
      const existing = await db.adImageOfflineOperation.findUnique({ where: { operationId } });
      if (existing) {
        if (existing.adId !== id || existing.userId !== userId) {
          throw new Error('OFFLINE_IMAGE_OP_ID_CONFLICT');
        }
        return;
      }
      await db.$executeRaw`UPDATE "ads" SET "images" = array_cat("images", ${newImages}::text[]) WHERE "id" = ${id}`;
      await db.adImageOfflineOperation.create({
        data: { operationId, adId: id, userId, imageUrls: newImages },
      });
    };
    if (tx) {
      await apply(tx);
      return tx.ad.findUniqueOrThrow({ where: { id }, include: adWithRelations });
    }
    await prisma.$transaction(apply);
    return prisma.ad.findUniqueOrThrow({ where: { id }, include: adWithRelations });
  },

  // D-02: atomic image removal — no read-before-write race
  removeImage: async (id: string, imageUrl: string): Promise<AdWithAuthor> => {
    await prisma.$executeRaw`
      UPDATE "ads"
      SET "images" = array_remove("images", ${imageUrl})
      WHERE "id" = ${id}
    `;
    return prisma.ad.findUniqueOrThrow({ where: { id }, include: adWithRelations });
  },

  // Gap #11: reorderImages is a full-array replace, unlike
  // addImages/removeImage above — there's no existing/new split to
  // reconcile, so a plain UPDATE (no raw-SQL array surgery) is both
  // correct and simpler. The caller (ads.service.ts) is responsible for
  // verifying orderedImages is a permutation of the current images
  // before this ever runs; this method trusts its input.
  reorderImages: async (id: string, orderedImages: string[]): Promise<AdWithAuthor> =>
    prisma.ad.update({ where: { id }, data: { images: orderedImages }, include: adWithRelations }),

  incrementViews: async (id: string): Promise<void> => {
    await prisma.ad.update({ where: { id }, data: { views: { increment: 1 } } });
  },

  softDelete: async (id: string): Promise<void> => {
    await prisma.ad.update({ where: { id }, data: { status: AdStatus.DELETED } });
  },
};
