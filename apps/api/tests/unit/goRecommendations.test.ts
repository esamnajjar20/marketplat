/**
 * Unit tests for the item-12 PR B Go-first cutover helper. Fetch is
 * stubbed; the flag and worker connection are env-driven per call.
 */
import {
  fetchGoHomeFeedRails,
  fetchGoRecommendationIds,
  isGoHomeFeedEnabled,
  isGoRecommendationsEnabled,
} from '../../src/shared/go-worker/goRecommendations';

describe('isGoRecommendationsEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_RECOMMENDATIONS_ENABLED;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_RECOMMENDATIONS_ENABLED;
    expect(isGoRecommendationsEnabled()).toBe(false);
    process.env.GO_WORKER_RECOMMENDATIONS_ENABLED = '1';
    expect(isGoRecommendationsEnabled()).toBe(false);
    process.env.GO_WORKER_RECOMMENDATIONS_ENABLED = ' true ';
    expect(isGoRecommendationsEnabled()).toBe(true);
  });
});

describe('fetchGoRecommendationIds', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
  });

  it('posts the rail request and returns the ordered IDs', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ids: ['a', 'b'] }) });
    const ids = await fetchGoRecommendationIds({
      type: 'store',
      limit: 6,
      city: 'Gaza',
      userId: 'user-1',
      excludeStoreId: 'st-9',
      lat: 31.5,
      lng: 34.47,
    });
    expect(ids).toEqual(['a', 'b']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/recommendations/aggregate');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({
      type: 'store',
      limit: 6,
      city: 'Gaza',
      userId: 'user-1',
      excludeAdId: '',
      excludeProductId: '',
      excludeServiceListingId: '',
      excludeStoreId: 'st-9',
      serviceTypeId: '',
      lat: 31.5,
      lng: 34.47,
    });
  });

  it('throws when the worker connection is unconfigured', async () => {
    delete process.env.GO_WORKER_URL;
    await expect(fetchGoRecommendationIds({ type: 'ad', limit: 3 })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on non-OK, rejected and malformed responses (caller falls back)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(fetchGoRecommendationIds({ type: 'ad', limit: 3 })).rejects.toThrow();

    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(fetchGoRecommendationIds({ type: 'ad', limit: 3 })).rejects.toThrow();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ids: ['a', 42] }) });
    await expect(fetchGoRecommendationIds({ type: 'ad', limit: 3 })).rejects.toThrow();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ unexpected: true }) });
    await expect(fetchGoRecommendationIds({ type: 'ad', limit: 3 })).rejects.toThrow();
  });
});

describe('isGoHomeFeedEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_HOME_FEED_ENABLED;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_HOME_FEED_ENABLED;
    expect(isGoHomeFeedEnabled()).toBe(false);
    process.env.GO_WORKER_HOME_FEED_ENABLED = 'true';
    expect(isGoHomeFeedEnabled()).toBe(true);
  });
});

describe('fetchGoHomeFeedRails', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
  });

  const input = { userId: 'user-1', city: 'Gaza', perType: 24, storeLimit: 6, providerLimit: 6 };

  it('returns all five rails as ordered ID lists', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ads: { ids: ['a1'] },
        products: { ids: ['p1'] },
        services: { ids: ['s1'] },
        stores: { ids: ['st1'] },
        providers: { ids: ['pr1'] },
        durationMs: 30,
      }),
    });
    await expect(fetchGoHomeFeedRails(input)).resolves.toEqual({
      ads: ['a1'],
      products: ['p1'],
      services: ['s1'],
      stores: ['st1'],
      providers: ['pr1'],
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/home/feed-rails');
    expect(JSON.parse(init.body)).toEqual({
      userId: 'user-1',
      city: 'Gaza',
      perType: 24,
      storeLimit: 6,
      providerLimit: 6,
    });
  });

  it('throws when any rail is null (Go settle failure) so the caller falls back', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ads: { ids: ['a1'] },
        products: { ids: ['p1'] },
        services: { ids: ['s1'] },
        stores: null,
        providers: { ids: ['pr1'] },
      }),
    });
    await expect(fetchGoHomeFeedRails(input)).rejects.toThrow();
  });

  it('throws on non-OK and malformed responses', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    await expect(fetchGoHomeFeedRails(input)).rejects.toThrow();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ads: { ids: ['a1', 7] } }) });
    await expect(fetchGoHomeFeedRails(input)).rejects.toThrow();
  });
});
