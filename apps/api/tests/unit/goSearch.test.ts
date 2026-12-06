/**
 * Unit tests for the item-14 PR B Go-first search cutover helper. Fetch
 * is stubbed; the flag and worker connection are env-driven per call.
 */
import { fetchGoSearch, isGoSearchEnabled } from '../../src/shared/go-worker/goSearch';

describe('isGoSearchEnabled', () => {
  afterEach(() => {
    delete process.env.GO_WORKER_SEARCH_ENABLED;
  });

  it('is off by default and only on for the exact string "true"', () => {
    delete process.env.GO_WORKER_SEARCH_ENABLED;
    expect(isGoSearchEnabled()).toBe(false);
    process.env.GO_WORKER_SEARCH_ENABLED = '1';
    expect(isGoSearchEnabled()).toBe(false);
    process.env.GO_WORKER_SEARCH_ENABLED = ' true ';
    expect(isGoSearchEnabled()).toBe(true);
  });
});

describe('fetchGoSearch', () => {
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

  it('posts the full query shape and returns rows + total', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ rows: [{ id: 'a1', type: 'ad' }], total: 7, durationMs: 12 }),
    });
    const page = await fetchGoSearch({ q: 'موبايل', type: 'all', sort: 'relevance', page: 2, limit: 20, radius: 10 });
    expect(page).toEqual({ rows: [{ id: 'a1', type: 'ad' }], total: 7 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker:9000/internal/search/query');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toMatchObject({ q: 'موبايل', type: 'all', page: 2, limit: 20 });
  });

  it('throws when the worker connection is unconfigured', async () => {
    delete process.env.GO_WORKER_TOKEN;
    await expect(fetchGoSearch({ type: 'all', sort: 'newest', page: 1, limit: 20, radius: 10 })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on non-OK, rejected and malformed responses (caller falls back)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    await expect(fetchGoSearch({ type: 'all', sort: 'newest', page: 1, limit: 20, radius: 10 })).rejects.toThrow();

    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(fetchGoSearch({ type: 'all', sort: 'newest', page: 1, limit: 20, radius: 10 })).rejects.toThrow();

    // missing numeric total
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ rows: [] }) });
    await expect(fetchGoSearch({ type: 'all', sort: 'newest', page: 1, limit: 20, radius: 10 })).rejects.toThrow();

    // malformed row
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ rows: [{ id: 1 }], total: 1 }) });
    await expect(fetchGoSearch({ type: 'all', sort: 'newest', page: 1, limit: 20, radius: 10 })).rejects.toThrow();
  });
});
