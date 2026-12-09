import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('@/api/client', () => ({
  apiRequest,
  ApiError: class ApiError extends Error {},
}));
vi.mock('@/storage/entity-create-outbox', () => ({
  cacheOfflineCreationReferenceData: vi.fn(),
  readOfflineCreationReferenceData: vi.fn(),
}));
vi.mock('@/storage/public-cache', () => ({
  deletePublicCacheEntriesByPrefix: vi.fn(),
  deletePublicCacheEntry: vi.fn(),
}));
vi.mock('../media/direct-upload.api', () => ({ uploadMobileImagesDirect: vi.fn() }));

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe('fetchStores', () => {
  it('passes the abort signal through to the API request', async () => {
    apiRequest.mockResolvedValueOnce({
      success: true,
      data: [],
      meta: { pagination: { page: 1, totalPages: 1, total: 0 } },
    });
    const { fetchStores } = await import('../commerce.api');
    const controller = new AbortController();
    await fetchStores({ page: 1, limit: 30, search: 'متجر', signal: controller.signal });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [path, options] = apiRequest.mock.calls[0] as [string, { signal?: AbortSignal }];
    expect(path).toContain('/api/v1/stores?');
    expect(options?.signal).toBe(controller.signal);
  });
});
