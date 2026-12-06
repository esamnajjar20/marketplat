/**
 * Unit tests for the item-14 search shadow helper. Fetch is stubbed; the
 * shadow flag and worker connection are env-driven per call.
 */
import {
  isSearchShadowEnabled,
  runSearchShadow,
} from '../../src/shared/go-worker/searchShadow';
import type { UnifiedSearchResponse } from '../../src/modules/discovery/search/search.types';

describe('isSearchShadowEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_SEARCH_SHADOW;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_SEARCH_SHADOW;
    expect(isSearchShadowEnabled()).toBe(false);
    process.env.GO_WORKER_SEARCH_SHADOW = '1';
    expect(isSearchShadowEnabled()).toBe(false);
    process.env.GO_WORKER_SEARCH_SHADOW = ' true ';
    expect(isSearchShadowEnabled()).toBe(true);
  });
});

describe('runSearchShadow', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_SEARCH_SHADOW = 'true';
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_SEARCH_SHADOW;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
  });

  const served: UnifiedSearchResponse = {
    results: [
      {
        id: 'a1',
        type: 'ad',
        title: 't',
        description: 'd',
        image: null,
        city: 'Gaza',
        rating: 0,
        views: 0,
        price: null,
        seller: { id: 's1', name: 'n', verified: false, type: 'user' },
        url: '/ads/a1',
        createdAt: new Date().toISOString(),
        latitude: null,
        longitude: null,
        distanceKm: null,
      },
    ],
    pagination: { total: 1, page: 1, limit: 20, totalPages: 1, hasNextPage: false, hasPrevPage: false },
  };

  const input = {
    query: { q: 'موبايل', type: 'all' as const, sort: 'relevance' as const, page: 1, limit: 20, radius: 10 },
    served,
    expressDurationMs: 42,
  };

  it('posts the full query shape to the Go search endpoint with the bearer token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ rows: [{ id: 'a1', type: 'ad' }], total: 1, durationMs: 12 }),
    });
    await expect(runSearchShadow(input)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/search/query');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({
      q: 'موبايل',
      city: '',
      type: 'all',
      categoryId: '',
      minPrice: null,
      maxPrice: null,
      condition: '',
      sort: 'relevance',
      page: 1,
      limit: 20,
      lat: null,
      lng: null,
      radius: 10,
    });
  });

  it('is a no-op when the flag is off', async () => {
    delete process.env.GO_WORKER_SEARCH_SHADOW;
    await runSearchShadow(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is a no-op when the worker connection is unconfigured', async () => {
    delete process.env.GO_WORKER_URL;
    await expect(runSearchShadow(input)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws on a rejected, non-OK or malformed Go response', async () => {
    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(runSearchShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(runSearchShadow(input)).resolves.toBeUndefined();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ unexpected: true }) });
    await expect(runSearchShadow(input)).resolves.toBeUndefined();
  });
});
