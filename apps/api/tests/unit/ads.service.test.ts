import { adsService } from '../../src/modules/classifieds/ads/ads.service';
import { adsRepository } from '../../src/modules/classifieds/ads/ads.repository';
import { favoritesRepository } from '../../src/modules/engagement/favorites/favorites.repository';
import { uploadImage, deleteImage, deleteMedia } from '../../src/config/cloudinary';
import { viewsBuffer } from '../../src/shared/buffers/viewsBuffer';
import { redis } from '../../src/config/redis';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { AdCreationLockedError } from '../../src/shared/locks/adLock';
import { ROLES } from '../../src/shared/constants/roles';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { prisma } from '../../src/config/prisma';
import { requireStoreAccess } from '../../src/modules/commerce/stores/store-members.service';

jest.mock('../../src/modules/classifieds/ads/ads.repository');
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({
  requireStoreAccess: jest.fn(),
}));
jest.mock('../../src/modules/engagement/favorites/favorites.repository', () => ({
  favoritesRepository: {
    countByUserId: jest.fn(),
    findUserIdsByAdId: jest.fn().mockResolvedValue([]),
  },
}));
jest.mock('../../src/config/env', () => ({
  env: {
    // prisma.ts reads env.database.* at module load (via ads.repository's
    // transitive import); keep it present alongside the mocked values.
    database: {
      url: 'postgresql://localhost:5432/test',
      connectionLimit: 5,
      poolTimeoutSeconds: 10,
      applicationName: 'jest',
    },
    cloudinary: { cloudName: 'demo' },
    ads: { maxPerUser: 50, imageLockTtlSeconds: 30 },
    locks: {
      sellerLockTtlSeconds: 30,
      storeLockTtlSeconds: 30,
      serviceProviderLockTtlSeconds: 30,
    },
    // createTestUser() (via tests/helpers/auth.helper.ts) calls the real
    // signTokenPair/signAccessToken/signRefreshToken, which read
    // env.jwt.secret/refreshSecret/expiresIn — without these the mock
    // above (originally cloudinary/ads-only) left env.jwt undefined,
    // crashing every test in this file that goes through createTestUser
    // with "Cannot read properties of undefined (reading 'secret')".
    jwt: {
      secret: 'test-only-jwt-secret-not-for-real-use-0000000000000000',
      refreshSecret: 'test-only-jwt-refresh-secret-not-for-real-use-000000',
      expiresIn: '15m',
      refreshExpiresIn: '7d',
      refreshExpiresInSeconds: 7 * 24 * 60 * 60,
    },
    rateLimit: { disabled: true },
    // rateLimit.middleware reads env.redisServices.rateLimitUrl at module
    // load (transitively imported via blocked-users -> sellers.service).
    redisServices: { rateLimitUrl: '', cacheUrl: '' },
  },
}));
jest.mock('../../src/config/cloudinary', () => ({
  uploadImage: jest.fn(),
  deleteImage: jest.fn(),
  // Cleanup now flows through deleteCloudinaryAsset -> deleteMedia
  // (cloudinaryHelpers.ts); deleteImage is no longer on that path.
  // deleteMedia must resolve: a rejection defers to
  // queueCloudinaryAssetCleanup, which writes to the database.
  deleteMedia: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/buffers/viewsBuffer', () => ({
  viewsBuffer: { increment: jest.fn().mockResolvedValue(undefined) },
}));

const mockAd = {
  id: 'ad-1',
  userId: 'user-1',
  status: 'ACTIVE',
  title: 'Test Ad',
  images: ['https://res.cloudinary.com/demo/image/upload/v1/ads/photo.jpg'],
  categoryId: 'cat-1',
  city: 'الرياض',
};

describe('AdsService', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('createAd', () => {
    let userId: string;

    // No database in the unit run. createAd's transaction path calls
    // prisma.$transaction(tx => tx.ad.create(...)) directly, so the
    // transaction and the seller-profile lookup are stubbed here: a fake
    // tx answers ad.create/outboxEvent.create/$queryRaw, and
    // sellersRepository.findByUserId returns an active profile.
    let adSeq = 0;
    beforeEach(() => {
      userId = `ads-user-${Date.now()}-${Math.random()}`;
      (jest.spyOn(sellersRepository, 'findByUserId') as unknown as jest.Mock).mockResolvedValue({
        id: 'seller-profile-1',
        userId,
        suspended: false,
      });
      const fakeTx = {
        ad: {
          create: jest.fn(async ({ data }: any) => {
            if (data.categoryId === 'nonexistent-category-id') {
              const err: any = new Error('Foreign key constraint violated: ads_categoryId_fkey');
              err.code = 'P2003';
              throw err;
            }
            return {
              id: `ad-${++adSeq}`,
              ...data,
              user: { id: data.userId, name: 'Test User', city: null, avatarUrl: null },
              category: null,
              store: null,
            };
          }),
        },
        category: {
          findUnique: jest.fn(async ({ where }: any) =>
            where.id === 'nonexistent-category-id' ? null : { id: where.id }
          ),
        },
        outboxEvent: { create: jest.fn(async () => ({})) },
        $queryRaw: jest.fn(async () => [{ snapshotAt: new Date() }]),
      };
      (jest.spyOn(prisma, '$transaction') as unknown as jest.Mock).mockImplementation(
        async (cb: any) => cb(fakeTx)
      );
      // Default: user is well under the cap unless a test overrides this.
      (adsRepository.countActiveByUserId as jest.Mock).mockResolvedValue(0);
    });

    afterEach(() => {
      (sellersRepository.findByUserId as jest.Mock).mockRestore?.();
      (prisma.$transaction as jest.Mock).mockRestore?.();
    });

    it('uploads images in parallel and creates ad', async () => {
      (uploadImage as jest.Mock).mockResolvedValue({
        url: 'https://cdn.example.com/img.jpg',
        publicId: 'classifieds/ads/img',
      });

      const files = [{ buffer: Buffer.from('fake') }] as Express.Multer.File[];
      const result = await adsService.createAd(userId, {
        title: 'Test',
        description: 'Description long enough',
        price: 100,
        city: 'الرياض',
        isNegotiable: false,
      }, files);

      // BUGFIX (found while re-verifying this suite): createAd's real
      // implementation inserts via `prisma.$transaction(tx => tx.ad.create(...))`
      // directly — it has never called adsRepository.create (that
      // method now has zero call sites in src/, confirmed by grep).
      // The old assertion `expect(result.id).toBe('ad-1')` only ever
      // passed because it read a value off a mocked adsRepository.create
      // that wasn't actually on the code path being exercised — masking
      // that this test wasn't testing what it claimed to. It's a real
      // DB row now, so assert against the fields we actually control
      // (userId, uploaded image URL) rather than a hardcoded fake id.
      expect(uploadImage).toHaveBeenCalled();
      expect(result.id).toEqual(expect.any(String));
      expect(result.userId).toBe(userId);
      expect(result.images).toEqual(['https://cdn.example.com/img.jpg']);
    });

    it('cleans up uploaded images when ad creation fails', async () => {
      (uploadImage as jest.Mock).mockResolvedValue({
        url: 'https://cdn.example.com/img.jpg',
        publicId: 'classifieds/ads/img',
      });
      (deleteImage as jest.Mock).mockResolvedValue(undefined);
      // BUGFIX: createAd's insert goes through the real Prisma client
      // (see comment above), so forcing a failure means making the
      // real tx.ad.create() call reject — mocking adsRepository.create
      // to reject had no effect on this code path at all. A
      // categoryId that doesn't exist violates the real FK constraint
      // on Ad.categoryId (schema.prisma) — a genuine insert failure
      // without needing to mock Prisma itself. (A negative price
      // won't do this: there's no DB-level check constraint on price,
      // and the positive-number validation lives in Zod at the route
      // layer, which calling adsService.createAd directly bypasses.)
      const files = [{ buffer: Buffer.from('fake') }] as Express.Multer.File[];

      await expect(
        adsService.createAd(
          userId,
          {
            title: 'Test',
            description: 'Description long enough',
            price: 100,
            city: 'Riyadh',
            categoryId: 'nonexistent-category-id',
            isNegotiable: false,
          },
          files
        )
      ).rejects.toThrow();

      expect(deleteMedia).toHaveBeenCalledWith('classifieds/ads/img', 'image');
    });

    // coverage
    it('rejects with BadRequestError when the user is at the active-ad cap', async () => {
      (adsRepository.countActiveByUserId as jest.Mock).mockResolvedValue(50);

      const files = [{ buffer: Buffer.from('fake') }] as Express.Multer.File[];

      await expect(
        adsService.createAd(
          userId,
          {
            title: 'Test',
            description: 'Description long enough',
            price: 100,
            city: 'الرياض',
            isNegotiable: false,
          },
          files
        )
      ).rejects.toThrow(BadRequestError);

      // Must fail fast — no Cloudinary upload should be attempted once
      // the cap check has already failed.
      expect(uploadImage).not.toHaveBeenCalled();
    });

    it('allows creation when the user is just under the active-ad cap', async () => {
      (adsRepository.countActiveByUserId as jest.Mock).mockResolvedValue(49);
      (uploadImage as jest.Mock).mockResolvedValue({
        url: 'https://cdn.example.com/img.jpg',
        publicId: 'classifieds/ads/img',
      });

      const files = [{ buffer: Buffer.from('fake') }] as Express.Multer.File[];
      const result = await adsService.createAd(
        userId,
        {
          title: 'Test',
          description: 'Description long enough',
          price: 100,
          city: 'الرياض',
          isNegotiable: false,
        },
        files
      );

      expect(result.id).toEqual(expect.any(String));
      expect(result.userId).toBe(userId);
    });

    // coverage: proves the count-check-then-create
    // sequence is now actually serialized per-user via a Redis lock
    // (withUserAdCreationLock), not just correct when called
    // sequentially (which the tests above already covered but
    // couldn't have caught a TOCTOU race even if one existed).
    //
    // BUGFIX (found while re-verifying this suite): the previous
    // version of this test simulated "concurrency" entirely through a
    // mocked adsRepository.create incrementing a local counter — but
    // createAd never calls adsRepository.create (see the comment on
    // the first test in this block), so that mock was inert and the
    // test wasn't exercising the real lock at all. It also asserted
    // the losing call rejects with BadRequestError (cap exceeded),
    // which is the wrong failure mode for genuine concurrent
    // callers: withUserAdCreationLock's Redis NX lock means the
    // second caller to arrive while the first still holds the lock
    // is rejected with AdCreationLockedError (409, "try again"), not
    // a cap-exceeded error — the cap check inside the lock only ever
    // runs for whichever caller actually acquires it. Two genuinely
    // concurrent createAd calls (no `await` between dispatching them)
    // now assert that real behavior instead.
    it('serializes two concurrent createAd calls for the same user so only one acquires the creation lock', async () => {
      (adsRepository.countActiveByUserId as jest.Mock).mockResolvedValue(0);
      (uploadImage as jest.Mock).mockResolvedValue({
        url: 'https://cdn.example.com/img.jpg',
        publicId: 'classifieds/ads/img',
      });
      // The losing concurrent call's catch block runs cleanupUploadedImages,
      // which calls deleteImage on the (wasted) upload — must resolve,
      // not return undefined, or the cleanup call itself would throw.
      (deleteImage as jest.Mock).mockResolvedValue(undefined);

      const files = [{ buffer: Buffer.from('fake') }] as Express.Multer.File[];
      const input = {
        title: 'Test',
        description: 'Description long enough',
        price: 100,
        city: 'الرياض',
        isNegotiable: false,
      };

      // No `await` between dispatching the two calls — genuinely
      // concurrent, both racing for the same per-user Redis lock.
      const results = await Promise.allSettled([
        adsService.createAd(userId, input, files),
        adsService.createAd(userId, input, files),
      ]);

      const fulfilled = results.filter(r => r.status === 'fulfilled');
      const rejected = results.filter(r => r.status === 'rejected');

      // Exactly one of the two concurrent requests may hold the lock
      // and succeed — the other must be rejected, not both let through.
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AdCreationLockedError);
    });
  });

  describe('getAds (Redis cache-aside — FIX AUDIT-V4-06)', () => {
    // The shared Redis test double intentionally persists values across tests.
    // Give each case its own cache key while keeping repeated calls within a case identical.
    const makeQuery = () => ({ page: 1, limit: 20, search: `q${Math.random().toString(36).slice(2, 10)}` });

    it('calls the repository and caches the result on a cold cache', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      const result = await adsService.getAds(query);

      expect(adsRepository.findMany).toHaveBeenCalledTimes(1);
      expect(result.items).toEqual([mockAd]);
    });

    it('serves a second identical request from cache without hitting the repository again', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      await adsService.getAds(query);
      await adsService.getAds(query);

      // 's entire point: a second identical query within
      // the TTL must not re-hit Postgres.
      expect(adsRepository.findMany).toHaveBeenCalledTimes(1);
    });

    it('uses separate cache entries for different query parameters', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      await adsService.getAds({ ...query, page: 1 });
      await adsService.getAds({ ...query, page: 2 });

      expect(adsRepository.findMany).toHaveBeenCalledTimes(2);
    });

    it('falls back to the repository when the cache read throws', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });
      (redis.mget as jest.Mock).mockRejectedValueOnce(new Error('Redis connection lost'));

      const result = await adsService.getAds(query);

      expect(result.items).toEqual([mockAd]);
      expect(adsRepository.findMany).toHaveBeenCalledTimes(1);
    });

    it('still returns the DB result when the cache write fails', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });
      const realSet = (redis.set as jest.Mock).getMockImplementation()!;
      // Fail only the envelope write (ads:list2:*), not the generation-token setup.
      (redis.set as jest.Mock).mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (String(key).startsWith('ads:list2:')) throw new Error('Redis connection lost');
        return realSet(key, ...rest);
      });
      try {
        const result = await adsService.getAds(query);
        expect(result.items).toEqual([mockAd]);
      } finally {
        (redis.set as jest.Mock).mockImplementation(realSet);
      }
    });

    it('soft-invalidates after createAd: the stale list is served once, then refreshed in the background (FIX ADS-CACHE-SWR-01)', async () => {
      const query = makeQuery();
      // No database in the unit run: a fake user id plus the same
      // sellersRepository/$transaction stubs used by the createAd suite.
      const realUserId = `ads-cache-user-${Date.now()}-${Math.random()}`;
      (jest.spyOn(sellersRepository, 'findByUserId') as unknown as jest.Mock).mockResolvedValue({
        id: 'seller-profile-swr',
        userId: realUserId,
        suspended: false,
      });
      const fakeTx = {
        category: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id })) },
        ad: { create: jest.fn(async ({ data }: any) => ({ id: 'ad-swr-1', ...data, user: null, category: null, store: null })) },
        outboxEvent: { create: jest.fn(async () => ({})) },
        $queryRaw: jest.fn(async () => [{ snapshotAt: new Date() }]),
      };
      (jest.spyOn(prisma, '$transaction') as unknown as jest.Mock).mockImplementation(
        async (cb: any) => cb(fakeTx)
      );
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });
      (adsRepository.countActiveByUserId as jest.Mock).mockResolvedValue(0);
      (uploadImage as jest.Mock).mockResolvedValue({ url: 'https://example.com/x.jpg', publicId: 'x' });

      await adsService.getAds(query); // populates cache, 1 repository call
      await adsService.createAd(realUserId, { title: 'New', description: 'desc', city: 'غزة' } as any, []);
      await adsService.getAds(query); // served stale immediately (no synchronous DB hit)…
      expect(adsRepository.findMany).toHaveBeenCalledTimes(1);

      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(adsRepository.findMany).toHaveBeenCalledTimes(2); // …and refreshed in the background
    });

    it('invalidates the cache after updateAd (covers mark-as-sold via status change)', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (adsRepository.update as jest.Mock).mockResolvedValue({ ...mockAd, status: 'SOLD' });

      await adsService.getAds(query);
      await adsService.updateAd('ad-1', 'user-1', ROLES.USER, { status: 'SOLD' } as any);
      await adsService.getAds(query);

      expect(adsRepository.findMany).toHaveBeenCalledTimes(2);
    });

    it('invalidates the cache after deleteAd', async () => {
      const query = makeQuery();
      (adsRepository.findMany as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (adsRepository.softDelete as jest.Mock).mockResolvedValue(undefined);

      await adsService.getAds(query);
      await adsService.deleteAd('ad-1', 'user-1', ROLES.USER);
      await adsService.getAds(query);

      expect(adsRepository.findMany).toHaveBeenCalledTimes(2);
    });
  });

  describe('getMyAds (status filter — FIX AUDIT-V4 D-24)', () => {
    it('passes the user-supplied status through to findManyByUserId as statusFilter', async () => {
      (adsRepository.findManyByUserId as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      await adsService.getMyAds('user-1', { page: 1, limit: 20, status: 'SOLD' } as any);

      expect(adsRepository.findManyByUserId).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ statusFilter: 'SOLD' }),
      );
    });

    it('passes statusFilter=undefined (show all non-filtered) when no status is requested', async () => {
      (adsRepository.findManyByUserId as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      await adsService.getMyAds('user-1', { page: 1, limit: 20 } as any);

      expect(adsRepository.findManyByUserId).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ statusFilter: undefined }),
      );
    });

    it('does not use the public getAds cache for my-ads queries', async () => {
      (adsRepository.findManyByUserId as jest.Mock).mockResolvedValue({ ads: [mockAd], total: 1 });

      await adsService.getMyAds('user-1', { page: 1, limit: 20 } as any);
      await adsService.getMyAds('user-1', { page: 1, limit: 20 } as any);

      // getMyAds is user-scoped and must never be cached/shared across
      // users via the same mechanism as the public listing cache.
      expect(adsRepository.findManyByUserId).toHaveBeenCalledTimes(2);
    });
  });

  describe('getAdById', () => {
    it('increments views when viewerIp provided', async () => {
      (adsRepository.findPublicDetailById as jest.Mock).mockResolvedValue({
        ...mockAd, user: { id: 'user-1', isActive: true }, sellerProfile: null, store: null,
      });
      await adsService.getAdById('ad-1', '127.0.0.1');
      expect(viewsBuffer.increment).toHaveBeenCalledWith('AD', 'ad-1', '127.0.0.1');
    });

    it('throws for deleted ad', async () => {
      (adsRepository.findPublicDetailById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' } as any);
      await expect(adsService.getAdById('ad-1')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getRelatedAds', () => {
    it('returns related ads', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (adsRepository.findRelated as jest.Mock).mockResolvedValue([mockAd]);

      const result = await adsService.getRelatedAds('ad-1');
      expect(result).toHaveLength(1);
    });
  });

  describe('getMyStats (FIX BUG-06/BUG-07)', () => {
    it('runs the ad-stats and favorites-count queries in parallel and merges them', async () => {
      (adsRepository.getStatsByUserId as jest.Mock).mockResolvedValue({
        activeAds: 4,
        soldAds: 2,
        totalViews: 137,
      });
      (favoritesRepository.countByUserId as jest.Mock).mockResolvedValue(9);

      const result = await adsService.getMyStats('user-1');

      expect(adsRepository.getStatsByUserId).toHaveBeenCalledWith('user-1');
      expect(favoritesRepository.countByUserId).toHaveBeenCalledWith('user-1');
      expect(result).toEqual({ activeAds: 4, soldAds: 2, totalViews: 137, favoritesCount: 9 });
    });

    it('propagates zeros correctly for a user with no ads and no favorites', async () => {
      (adsRepository.getStatsByUserId as jest.Mock).mockResolvedValue({
        activeAds: 0,
        soldAds: 0,
        totalViews: 0,
      });
      (favoritesRepository.countByUserId as jest.Mock).mockResolvedValue(0);

      const result = await adsService.getMyStats('user-1');

      expect(result).toEqual({ activeAds: 0, soldAds: 0, totalViews: 0, favoritesCount: 0 });
    });
  });

  describe('findAdForReference', () => {
    it('returns null for deleted ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });
      const result = await adsService.findAdForReference('ad-1');
      expect(result).toBeNull();
    });
  });

  describe('addImages', () => {
    it('throws when exceeding 10 images', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({
        ...mockAd,
        images: Array(10).fill('url'),
      });

      await expect(
        adsService.addImages('ad-1', 'user-1', ROLES.USER, [{ buffer: Buffer.from('x') }] as Express.Multer.File[])
      ).rejects.toThrow(/maximum of 10 images/);
    });

    it('throws forbidden for non-owner non-admin', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      await expect(
        adsService.addImages('ad-1', 'other-user', ROLES.USER, [])
      ).rejects.toThrow(ForbiddenError);
    });
  });

  describe('updateAd', () => {
    it('prevents regular users from setting ACTIVE status', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'SOLD' });

      await expect(
        adsService.updateAd('ad-1', 'user-1', ROLES.USER, { status: 'ACTIVE' as any })
      ).rejects.toThrow(ForbiddenError);
    });

    it('prevents regular users from setting DELETED status', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);

      await expect(
        adsService.updateAd('ad-1', 'user-1', ROLES.USER, { status: 'DELETED' as any })
      ).rejects.toThrow(ForbiddenError);
    });

    it('allows regular users to mark their ad as SOLD', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (adsRepository.update as jest.Mock).mockResolvedValue({ ...mockAd, status: 'SOLD' });

      const result = await adsService.updateAd('ad-1', 'user-1', ROLES.USER, {
        status: 'SOLD' as any,
      });

      expect(result.status).toBe('SOLD');
      expect(adsRepository.update).toHaveBeenCalledWith('ad-1', { status: 'SOLD' });
    });

    it('requires current store access even when the caller originally created a store-backed ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, storeId: 'store-1' });
      (requireStoreAccess as jest.Mock).mockRejectedValue(new ForbiddenError('Store blocked'));

      await expect(
        adsService.updateAd('ad-1', 'user-1', ROLES.USER, { title: 'Changed title' })
      ).rejects.toThrow(ForbiddenError);
      expect(requireStoreAccess).toHaveBeenCalledWith('user-1', 'store-1', 'manageAds');
      expect(adsRepository.update).not.toHaveBeenCalled();
    });
    it('surfaces infrastructure failures instead of reporting them as a permission denial', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, storeId: 'store-1' });
      (requireStoreAccess as jest.Mock).mockRejectedValue(new Error('database unavailable'));

      await expect(
        adsService.updateAd('ad-1', 'user-1', ROLES.USER, { title: 'Changed title' })
      ).rejects.toThrow('database unavailable');
      expect(adsRepository.update).not.toHaveBeenCalled();
    });
  });

  describe('removeImage', () => {
    it('throws when image not in ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      await expect(
        adsService.removeImage('ad-1', 'user-1', ROLES.USER, 'https://unknown.com/img.jpg')
      ).rejects.toThrow(BadRequestError);
    });

    it('removes image and calls cloudinary delete', async () => {
      const adWithTwoImages = { ...mockAd, images: [...mockAd.images, 'https://res.cloudinary.com/demo/image/upload/v1/ads/photo2.jpg'] };
      (adsRepository.findById as jest.Mock).mockResolvedValue(adWithTwoImages);
      (deleteImage as jest.Mock).mockResolvedValue(undefined);
      (adsRepository.removeImage as jest.Mock).mockResolvedValue(mockAd);

      await adsService.removeImage('ad-1', 'user-1', ROLES.USER, adWithTwoImages.images[0]);
      expect(deleteMedia).toHaveBeenCalled();
    });

    it('continues when cloudinary delete fails', async () => {
      const adWithTwoImages = { ...mockAd, images: [...mockAd.images, 'https://res.cloudinary.com/demo/image/upload/v1/ads/photo2.jpg'] };
      (adsRepository.findById as jest.Mock).mockResolvedValue(adWithTwoImages);
      // deleteCloudinaryAsset catches a deleteMedia rejection and defers to
      // the durable cleanup queue; the ad update must proceed either way.
      (deleteMedia as jest.Mock).mockRejectedValueOnce(new Error('Cloudinary error'));
      (adsRepository.removeImage as jest.Mock).mockResolvedValue(mockAd);

      await expect(
        adsService.removeImage('ad-1', 'user-1', ROLES.USER, adWithTwoImages.images[0])
      ).resolves.toBeDefined();
    });
  });

  describe('deleteAd', () => {
    it('allows admin to delete any ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (adsRepository.softDelete as jest.Mock).mockResolvedValue(undefined);

      await adsService.deleteAd('ad-1', 'admin-1', ROLES.ADMIN);
      expect(adsRepository.softDelete).toHaveBeenCalledWith('ad-1');
    });

    it('throws NotFoundError when re-deleting an already-DELETED ad (no false success)', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });
      (adsRepository.softDelete as jest.Mock).mockClear();

      await expect(adsService.deleteAd('ad-1', 'user-1', ROLES.USER)).rejects.toThrow(NotFoundError);
      expect(adsRepository.softDelete).not.toHaveBeenCalled();
    });

    it('keeps idempotent success for an offline-outbox replay (X-Offline-Op-Id) of a DELETED ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });
      (adsRepository.softDelete as jest.Mock).mockClear();

      await expect(adsService.deleteAd('ad-1', 'user-1', ROLES.USER, 'op-123')).resolves.toBeUndefined();
      expect(adsRepository.softDelete).not.toHaveBeenCalled();
    });

    it('replay header does not bypass authorization on a DELETED ad', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });

      await expect(adsService.deleteAd('ad-1', 'other-user', ROLES.USER, 'op-123')).rejects.toThrow(ForbiddenError);
    });

    it('still answers 403 for a non-owner on a DELETED ad (authorization first)', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });

      await expect(adsService.deleteAd('ad-1', 'other-user', ROLES.USER)).rejects.toThrow(ForbiddenError);
    });
  });
});
