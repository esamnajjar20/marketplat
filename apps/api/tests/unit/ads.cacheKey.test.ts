/**
 * Regression coverage for buildAdsListCacheKey.
 *
 * Bug: the key was built by joining `k=v` pairs with '&', with the raw,
 * unencoded values. `city`, `categoryId` and `search` are user-controlled
 * free strings in which '&' and '=' are legal, so two different queries
 * serialized to the SAME Redis key:
 *
 *   {categoryId: 'c1', city: 'Gaza'}  -> "categoryId=c1&city=Gaza"
 *   {categoryId: 'c1&city=Gaza'}      -> "categoryId=c1&city=Gaza"
 *
 * A single unauthenticated GET /ads?categoryId=c1%26city%3DGaza cached its
 * (empty) result under the popular `categoryId=c1&city=Gaza` key, serving
 * wrong/empty results to every user of the real query until the SWR entry
 * refreshed, renewable indefinitely (cache poisoning / soft DoS).
 * The fix URL-encodes each value so the serialization is injective.
 */
import { buildAdsListCacheKey } from '../../src/modules/classifieds/ads/ads.service';
import type { GetAdsQuery } from '../../src/modules/classifieds/ads/ads.validation';

// ads.service.ts has a wide import graph; stub the side-effecting edges the
// same way ads.service.test.ts does so this file can import it in isolation.
jest.mock('../../src/config/env', () => ({
  env: {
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
    jwt: {
      secret: 'test-only-jwt-secret-not-for-real-use-0000000000000000',
      refreshSecret: 'test-only-jwt-refresh-secret-not-for-real-use-000000',
      expiresIn: '15m',
      refreshExpiresIn: '7d',
      refreshExpiresInSeconds: 7 * 24 * 60 * 60,
    },
    rateLimit: { disabled: true },
    redisServices: { rateLimitUrl: '', cacheUrl: '' },
  },
}));
jest.mock('../../src/modules/classifieds/ads/ads.repository');
jest.mock('../../src/config/cloudinary', () => ({
  uploadImage: jest.fn(),
  deleteImage: jest.fn(),
  deleteMedia: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    ad: { findUnique: jest.fn() },
    storeDetails: { findUnique: jest.fn() },
  },
}));

const q = (input: Partial<GetAdsQuery>): GetAdsQuery => input as GetAdsQuery;

describe('buildAdsListCacheKey', () => {
  it('never maps two different queries to the same key (delimiter injection)', () => {
    expect(buildAdsListCacheKey(q({ categoryId: 'c1', city: 'Gaza' }))).not.toBe(
      buildAdsListCacheKey(q({ categoryId: 'c1&city=Gaza' }))
    );
    expect(buildAdsListCacheKey(q({ search: 'x&sortBy=price' }))).not.toBe(
      buildAdsListCacheKey(q({ search: 'x', sortBy: 'price' }))
    );
    expect(buildAdsListCacheKey(q({ city: 'a=b', search: 'phone' }))).not.toBe(
      buildAdsListCacheKey(q({ city: 'a', search: 'b=phone' }))
    );
  });

  it('is stable regardless of object key insertion order', () => {
    expect(buildAdsListCacheKey(q({ city: 'غزة', search: 'سيارة' }))).toBe(
      buildAdsListCacheKey(q({ search: 'سيارة', city: 'غزة' }))
    );
  });

  it('still hashes overlong keys (the 120-char bound keeps working)', () => {
    const key = buildAdsListCacheKey(q({ search: 'ا'.repeat(200) }));
    expect(key).toMatch(/^ads:list2:[0-9a-f]{40}$/);
  });
});
