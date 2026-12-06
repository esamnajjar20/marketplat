/**
 * Unit tests for the item-12 recommendations shadow helper. Fetch is
 * stubbed; the shadow flag and worker connection are env-driven per call.
 */
import {
  compareRailIds,
  isRecommendationsShadowEnabled,
  runRecommendationsShadow,
} from '../../src/shared/go-worker/recommendationsShadow';

describe('compareRailIds', () => {
  it('reports identical rails as sameOrder with full overlap', () => {
    const result = compareRailIds(['a', 'b', 'c'], ['a', 'b', 'c']);
    expect(result).toMatchObject({ sameOrder: true, overlapRatio: 1, sharedPrefix: 3 });
  });

  it('reports empty rails as identical', () => {
    expect(compareRailIds([], [])).toMatchObject({ sameOrder: true, overlapRatio: 1, sharedPrefix: 0 });
  });

  it('measures a reordered-but-identical set', () => {
    const result = compareRailIds(['a', 'b', 'c'], ['c', 'b', 'a']);
    expect(result.sameOrder).toBe(false);
    expect(result.overlapRatio).toBe(1);
    expect(result.sharedPrefix).toBe(0);
  });

  it('measures partial overlap and shared prefix', () => {
    const result = compareRailIds(['a', 'b', 'x'], ['a', 'b', 'y']);
    expect(result).toMatchObject({ sameOrder: false, overlapRatio: 2 / 4, sharedPrefix: 2 });
  });

  it('handles disjoint rails', () => {
    expect(compareRailIds(['a'], ['b'])).toMatchObject({ sameOrder: false, overlapRatio: 0, sharedPrefix: 0 });
  });
});

describe('isRecommendationsShadowEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_RECOMMENDATIONS_SHADOW;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_RECOMMENDATIONS_SHADOW;
    expect(isRecommendationsShadowEnabled()).toBe(false);
    process.env.GO_WORKER_RECOMMENDATIONS_SHADOW = '1';
    expect(isRecommendationsShadowEnabled()).toBe(false);
    process.env.GO_WORKER_RECOMMENDATIONS_SHADOW = ' true ';
    expect(isRecommendationsShadowEnabled()).toBe(true);
  });
});

describe('runRecommendationsShadow', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_RECOMMENDATIONS_SHADOW = 'true';
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_RECOMMENDATIONS_SHADOW;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
  });

  const input = {
    request: { limit: 8, city: 'Gaza', excludeAdId: 'ad-1', userId: 'user-1' },
    servedIds: ['a', 'b'],
    cacheStatus: 'miss',
  };

  it('posts the request to the Go aggregate endpoint with the bearer token', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ids: ['a', 'b'], durationMs: 12 }) });
    await runRecommendationsShadow(input);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/recommendations/aggregate');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({
      type: '',
      limit: 8,
      city: 'Gaza',
      userId: 'user-1',
      excludeAdId: 'ad-1',
      excludeProductId: '',
      excludeServiceListingId: '',
      excludeStoreId: '',
      serviceTypeId: '',
      lat: null,
      lng: null,
    });
  });

  it('is a no-op when the flag is off', async () => {
    delete process.env.GO_WORKER_RECOMMENDATIONS_SHADOW;
    await runRecommendationsShadow(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is a no-op when the worker connection is unconfigured', async () => {
    delete process.env.GO_WORKER_URL;
    await expect(runRecommendationsShadow(input)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws on a rejected, non-OK or malformed Go response', async () => {
    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(runRecommendationsShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(runRecommendationsShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ unexpected: true }) });
    await expect(runRecommendationsShadow(input)).resolves.toBeUndefined();
  });
});
