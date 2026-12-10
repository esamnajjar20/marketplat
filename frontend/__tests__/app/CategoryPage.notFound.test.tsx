import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchServerApi = vi.fn();
vi.mock('@/lib/server/serverApiFetch', async () => {
  class ServerApiHttpError extends Error {
    statusCode: number; status: number; code?: string;
    constructor(status: number, code?: string) { super(`status ${status}`); this.statusCode = status; this.status = status; this.code = code; }
  }
  return { fetchServerApi: (...a: unknown[]) => fetchServerApi(...a), ServerApiHttpError };
});
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND'); },
}));
vi.mock('@/lib/prefetch', () => ({
  fetchPublicBrowsePage: vi.fn(),
  prefetchCategories: vi.fn(async () => undefined),
}));
vi.mock('@/lib/seo', () => ({ buildCategoryMetadata: (x: { name: string }) => ({ title: x.name }) }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));

import CategoryPage, { generateMetadata } from '@/app/(public)/categories/[slug]/page';
import { fetchPublicBrowsePage } from '@/lib/prefetch';
import { ServerApiHttpError } from '@/lib/server/serverApiFetch';

describe('/categories/[slug] unknown slug', () => {
  beforeEach(() => { fetchServerApi.mockReset(); });

  it('calls notFound() when the API answers 404 CATEGORY_NOT_FOUND', async () => {
    fetchServerApi.mockRejectedValue(new ServerApiHttpError(404, 'CATEGORY_NOT_FOUND'));
    await expect(CategoryPage({ params: Promise.resolve({ slug: 'nope-a' }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('keeps the soft path (no notFound) on a 500', async () => {
    fetchServerApi.mockRejectedValue(new ServerApiHttpError(500));
    await expect(CategoryPage({ params: Promise.resolve({ slug: 'nope-b' }) })).resolves.toBeTruthy();
  });

  it('normalizes invalid browse controls before server prefetch', async () => {
    fetchServerApi.mockResolvedValue({ data: { id: 'cat-1', nameAr: 'الفئة' } });
    await CategoryPage({
      params: Promise.resolve({ slug: 'test-filter' }),
      searchParams: Promise.resolve({ minPrice: '200', maxPrice: '50', sortBy: 'invalid', condition: 'invalid' }),
    });
    expect(fetchPublicBrowsePage).toHaveBeenLastCalledWith('/ads', expect.objectContaining({
      categoryId: 'cat-1', minPrice: 50, maxPrice: 200, sortBy: 'createdAt', condition: undefined,
    }), expect.anything());
  });

  it('titles a 404 slug as not-found', async () => {
    fetchServerApi.mockRejectedValue(new ServerApiHttpError(404, 'CATEGORY_NOT_FOUND'));
    const m = await generateMetadata({ params: Promise.resolve({ slug: 'nope-c' }) });
    expect(m.title).toBe('القسم غير موجود');
  });
});
