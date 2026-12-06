/**
 * Unit tests for the item-13 home-feed shadow helper. Fetch is stubbed;
 * the shadow flag and worker connection are env-driven per call.
 */
import {
  isHomeFeedShadowEnabled,
  runHomeFeedShadow,
} from '../../src/shared/go-worker/homeFeedShadow';

describe('isHomeFeedShadowEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_HOME_FEED_SHADOW;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_HOME_FEED_SHADOW;
    expect(isHomeFeedShadowEnabled()).toBe(false);
    process.env.GO_WORKER_HOME_FEED_SHADOW = '1';
    expect(isHomeFeedShadowEnabled()).toBe(false);
    process.env.GO_WORKER_HOME_FEED_SHADOW = ' true ';
    expect(isHomeFeedShadowEnabled()).toBe(true);
  });
});

describe('runHomeFeedShadow', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_HOME_FEED_SHADOW = 'true';
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_HOME_FEED_SHADOW;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
  });

  const input = {
    userId: 'user-1',
    city: 'Gaza',
    perType: 24,
    storeLimit: 6,
    providerLimit: 6,
    served: {
      ads: ['a1', 'a2'],
      products: ['p1'],
      services: ['s1'],
      stores: ['st1'],
      providers: ['pr1'],
    },
    cacheStatus: 'builder',
  };

  it('posts the request to the Go feed-rails endpoint with the bearer token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ads: { ids: ['a1', 'a2'] },
        products: { ids: ['p1'] },
        services: { ids: ['s1'] },
        stores: { ids: ['st1'] },
        providers: null,
        durationMs: 30,
      }),
    });
    await expect(runHomeFeedShadow(input)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/home/feed-rails');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({
      userId: 'user-1',
      city: 'Gaza',
      perType: 24,
      storeLimit: 6,
      providerLimit: 6,
    });
  });

  it('is a no-op when the flag is off', async () => {
    delete process.env.GO_WORKER_HOME_FEED_SHADOW;
    await runHomeFeedShadow(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is a no-op when the worker connection is unconfigured', async () => {
    delete process.env.GO_WORKER_URL;
    await expect(runHomeFeedShadow(input)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws on a rejected, non-OK or malformed Go response', async () => {
    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(runHomeFeedShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(runHomeFeedShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ unexpected: true }) });
    await expect(runHomeFeedShadow(input)).resolves.toBeUndefined();
  });
});
