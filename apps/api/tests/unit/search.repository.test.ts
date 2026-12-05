import {
  perBranchLimit,
  searchRepository,
} from '../../src/modules/discovery/search/search.repository';
import { prisma } from '../../src/config/prisma';
import type { SearchQuery } from '../../src/modules/discovery/search/search.validation';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
  },
}));

const baseQuery: SearchQuery = {
  type: 'all',
  sort: 'relevance',
  radius: 10,
};

describe('searchRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  it('retains enough rows per branch for deep pages without a fixed 500-row ceiling', () => {
    expect(perBranchLimit(0, 50)).toBe(50);
    expect(perBranchLimit(450, 50)).toBe(500);
    expect(perBranchLimit(500, 50)).toBe(550);
    expect(perBranchLimit(9_950, 50)).toBe(10_000);
  });

  describe('search', () => {
    it('issues one rows query and one count query per call (both against the same UNION), and returns them combined', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ id: 'p1', type: 'product' }])
        .mockResolvedValueOnce([{ count: 1n }]);

      const result = await searchRepository.search(baseQuery);

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      expect(result.rows).toEqual([{ id: 'p1', type: 'product' }]);
      expect(result.total).toBe(1);
    });

    it('type=all queries all four branches (2 queryRaw calls total, not one per branch)', async () => {
      // Every branch is UNIONed into a single SQL statement, so
      // "4 entities" must still mean exactly 2 $queryRaw calls (rows +
      // count) — one call per branch would mean the UNION strategy
      // silently regressed into N separate round trips.
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 0n }]);

      await searchRepository.search({ ...baseQuery, type: 'all' });

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('type=stores with a categoryId short-circuits to an empty result without querying the DB at all', async () => {
      // Stores have no category of their own (see search.repository.ts's
      // storeBranch) — a categoryId filter can never match a store, so
      // this must never reach $queryRaw.
      const result = await searchRepository.search({
        ...baseQuery,
        type: 'stores',
        categoryId: 'cat-1',
      });

      expect(result).toEqual({ rows: [], total: 0 });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('defaults total to 0 when the count query returns no rows', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const result = await searchRepository.search(baseQuery);

      expect(result.total).toBe(0);
    });

    it.each(['relevance', 'rating', 'newest', 'views'] as const)(
      'accepts sort=%s without throwing (every SearchSort value has a matching ORDER BY branch)',
      async sort => {
        (prisma.$queryRaw as jest.Mock)
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ count: 0n }]);
        await expect(searchRepository.search({ ...baseQuery, sort })).resolves.not.toThrow();
      }
    );

    // regression test: guards against a future edit
    // reintroducing a bare to_tsvector(coalesce(...)) column expression
    // (still *correct* — arabic_normalize only normalizes, it doesn't
    // change results for already-normalized input — but it would
    // silently stop matching the ads_search_idx/products_search_idx/
    // store_details_search_idx/service_listings_search_idx GIN indexes'
    // expression, degrading every search to a sequential scan with no
    // functional test failure to catch it).
    //
    // Reads the real Prisma.Sql object's public `.sql` property (every
    // Prisma.Sql instance exposes this — the flattened, parameterized
    // SQL text with $1/$2/... placeholders) rather than trying to
    // introspect the mocked $queryRaw call's tagged-arguments.
    // @prisma/client itself is NOT mocked in this file (only the
    // `prisma` client singleton is — see the jest.mock at the top), so
    // Prisma.sql/Prisma.join run as real, unmocked code here; `.sql` is
    // documented public API, not an internal implementation detail
    // this test would be gambling on.
    it('wraps every to_tsvector column expression and the search term itself in arabic_normalize(), matching the GIN indexes', async () => {
      let capturedSql = '';
      (prisma.$queryRaw as jest.Mock).mockImplementationOnce(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          // `unioned` (the UNION ALL of all branches) and `orderBySql`
          // are BOTH interpolated Prisma.Sql objects into this same
          // matching on `'UNION ALL'` in the flattened text
          // (rather than just taking the first Prisma.Sql-shaped value)
          // makes this robust to that call's own argument order ever
          // changing, since `unioned` is specifically what carries every
          // branch's arabic_normalize() column expression.
          const unioned = values.find(
            (v): v is { sql: string } =>
              typeof v === 'object' &&
              v !== null &&
              'sql' in v &&
              (v as { sql: string }).sql.includes('UNION ALL')
          );
          capturedSql = unioned?.sql ?? '';
          return Promise.resolve([]);
        }
      );
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ count: 0n }]);

      await searchRepository.search({ ...baseQuery, q: 'أحمد' });

      // Every branch's column expression (4 branches × title/name +
      // description = 8 occurrences).
      const columnWraps = (
        capturedSql.match(/to_tsvector\('simple', arabic_normalize\(coalesce\(/g) ?? []
      ).length;
      expect(columnWraps).toBeGreaterThanOrEqual(8);

      // The shared search-term wrap from buildTsQuery.
      expect(capturedSql).toContain("to_tsquery('simple', arabic_normalize(");
    });

    // AUDIT-FIX (ads-feature review): all four branches LEFT JOIN
    // seller_profiles (for rating/verified display) but previously
    // never filtered on it — a suspended seller's ads/products/store/
    // services were all still fully returned by this unified search
    // endpoint. adBranch needs an IN(subquery) since Ad.sellerProfileId
    // is nullable; the other three join through a required (non-null)
    // sellerProfileId column, so a direct `sp."suspended" = false` on
    // the already-joined alias is enough.
    it('excludes suspended sellers from every branch (ads/products/stores/services)', async () => {
      let capturedSql = '';
      (prisma.$queryRaw as jest.Mock).mockImplementationOnce(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          const unioned = values.find(
            (v): v is { sql: string } =>
              typeof v === 'object' &&
              v !== null &&
              'sql' in v &&
              (v as { sql: string }).sql.includes('UNION ALL')
          );
          capturedSql = unioned?.sql ?? '';
          return Promise.resolve([]);
        }
      );
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ count: 0n }]);

      await searchRepository.search({ ...baseQuery, type: 'all' });

      // adBranch: IN-subquery that also requires the seller's owner account to be active.
      expect(capturedSql).toContain('a."sellerProfileId" IN (');
      expect(capturedSql).toContain('WHERE sp."suspended" = false AND owner."isActive" = true');
      // productBranch, storeBranch, serviceBranch each filter on the
      // already-joined sp alias directly (the ad subquery adds one more match).
      const directSuspendedChecks = (capturedSql.match(/sp\."suspended" = false/g) ?? []).length;
      expect(directSuspendedChecks).toBe(4); // 3 direct branches + the ad subquery alias
    });
  });

  describe('buildUrl', () => {
    it.each([
      ['ad', 'a1', '/ads/a1'],
      ['product', 'p1', '/products/p1'],
      ['store', 's1', '/stores/s1'],
      ['service', 'sv1', '/services/sv1'],
    ] as const)('maps %s to %s', (type, id, expected) => {
      expect(searchRepository.buildUrl(type, id)).toBe(expected);
    });
  });

  describe('suggest', () => {
    it('uses the Go-maintained suggestion projection when its refresh is fresh', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockResolvedValueOnce([{ display_value: 'iPhone 15' }, { display_value: 'iPhone 16' }])
        .mockResolvedValueOnce([]); // search_query_trends_mv (queried in parallel with the entity projection)

      const result = await searchRepository.suggest('iph');

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
      expect(result).toEqual(['iPhone 15', 'iPhone 16']);
    });

    it('falls back to the four live source queries when the projection is stale', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: false }])
        .mockResolvedValueOnce([{ name: 'iPhone 15' }])
        .mockResolvedValueOnce([{ name: 'محل الجوالات' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      const result = await searchRepository.suggest('iph');

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(5);
      expect(result).toEqual(['iPhone 15', 'محل الجوالات']);
    });

    it('falls back to live source queries when the projection migration is not available', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockRejectedValueOnce(new Error('relation does not exist'))
        .mockResolvedValueOnce([{ name: 'iPhone 15' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await expect(searchRepository.suggest('iph')).resolves.toEqual(['iPhone 15']);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(5);
    });

    it('falls back to live queries if the projection read fails after a fresh status probe', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockRejectedValueOnce(new Error('materialized view unavailable'))
        .mockResolvedValueOnce([]) // trends query runs in parallel with the failing entity query
        .mockResolvedValueOnce([{ name: 'iPhone 15' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await expect(searchRepository.suggest('iph')).resolves.toEqual(['iPhone 15']);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(7);
    });

    it('de-duplicates indexed suggestions across sources and preserves source priority', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockResolvedValueOnce([
          { display_value: 'جوالات' },
          { display_value: 'هواتف' },
          { display_value: 'جوالات' },
        ])
        .mockResolvedValueOnce([]); // trends

      const result = await searchRepository.suggest('جو');

      expect(result).toEqual(['جوالات', 'هواتف']);
    });

    it('uses a parameterized literal-prefix pattern and escapes LIKE metacharacters', async () => {
      let capturedSql = '';
      let capturedValues: unknown[] = [];
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockImplementationOnce((strings: TemplateStringsArray, ...values: unknown[]) => {
          capturedSql = strings.join('?');
          capturedValues = values;
          return Promise.resolve([{ display_value: '50%_off' }]);
        })
        .mockResolvedValueOnce([]); // trends

      await searchRepository.suggest('50%_!');

      expect(capturedSql).toContain('ESCAPE');
      expect(capturedValues).toContain('50!%!_!!%');
    });

    it('caps indexed results to the requested limit', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockResolvedValueOnce([
          { display_value: 'a' },
          { display_value: 'b' },
          { display_value: 'c' },
          { display_value: 'd' },
        ])
        .mockResolvedValueOnce([]); // trends

      const result = await searchRepository.suggest('x', 3);

      expect(result).toEqual(['a', 'b', 'c']);
    });

    it('appends popular query phrases after catalog entities, deduplicated, reserving at most two slots', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ is_fresh: true }])
        .mockResolvedValueOnce([
          { display_value: 'a' },
          { display_value: 'b' },
          { display_value: 'c' },
          { display_value: 'd' },
        ])
        .mockResolvedValueOnce([
          { display_value: 'a' }, // already an entity suggestion
          { display_value: 't1' },
          { display_value: 't2' },
          { display_value: 't3' },
        ]);

      const result = await searchRepository.suggest('x', 5);

      expect(result).toEqual(['a', 'b', 'c', 't1', 't2']);
    });
  });
});
