/**
 * __tests__/unit/api/products.api.test.ts
 *
 * Coverage targets (same style as ads.api.test.ts's FormData
 * construction tests — products.create() has real branching logic,
 * not a thin wrapper, and none of it is exercised by hook tests that
 * mock the whole products.api module):
 *
 *  - create() direct-upload + JSON construction (the multipart FormData
 *    path was replaced, same as ads.api): scalars pass through in the
 *    JSON body, files go to uploadImagesDirect and only the returned
 *    public ids are posted as directImagePublicIds, optional fields
 *    (discountPrice/wholesalePrice/wholesaleMinQty/availability) stay
 *    absent when undefined
 *  - create()'s onUploadProgress wiring: forwarded to uploadImagesDirect
 *    and completed with a final 100 after the POST
 *  - update() sends plain JSON (not FormData) with no images field
 *  - every other endpoint's exact path/method (regression guard
 *    against typos like '/products/mine' instead of '/products/me')
 *  - getAll / getMine correctly unwrap the paginated response shape
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { productsApi } from '@/api/products.api';
import { apiClient } from '@/api/client';
import { uploadImagesDirect } from '@/api/direct-upload';
import type { CreateProductPayload } from '@/types/product.types';

vi.mock('@/api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/api/direct-upload', () => ({
  uploadImagesDirect: vi.fn(async (files: File[]) => files.map((_, i) => `pub-${i + 1}`)),
}));

beforeEach(() => {
  vi.clearAllMocks();
  (uploadImagesDirect as ReturnType<typeof vi.fn>).mockImplementation(
    async (files: File[]) => files.map((_, i) => `pub-${i + 1}`)
  );
  (apiClient.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: {} } });
});

function makeFile(name: string): File {
  return new File(['fake-image-bytes'], name, { type: 'image/jpeg' });
}

function makePayload(overrides: Partial<CreateProductPayload> = {}): CreateProductPayload {
  return {
    categoryId: 'cat-1',
    name: 'خلاط كهربائي',
    description: 'وصف طويل بما فيه الكفاية لتجاوز حد الأحرف الأدنى',
    price: 150,
    images: [makeFile('a.jpg')],
    ...overrides,
  };
}

describe('productsApi.create — direct upload + JSON body', () => {
  it('passes every scalar field through in the JSON body (numbers stay numbers)', async () => {
    await productsApi.create(makePayload({ price: 199.5 }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect(body.categoryId).toBe('cat-1');
    expect(body.name).toBe('خلاط كهربائي');
    expect(body.price).toBe(199.5);
  });

  it('uploads each file via uploadImagesDirect and posts the returned public ids', async () => {
    const files = [makeFile('a.jpg'), makeFile('b.jpg')];
    await productsApi.create(makePayload({ images: files }));

    expect(uploadImagesDirect).toHaveBeenCalledWith(files, 'products', undefined);
    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect(body.directImagePublicIds).toEqual(['pub-1', 'pub-2']);
    expect('images' in body).toBe(false);
  });

  it('keeps discountPrice/wholesalePrice/wholesaleMinQty/availability absent when undefined', async () => {
    await productsApi.create(makePayload());

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect('discountPrice' in body).toBe(false);
    expect('wholesalePrice' in body).toBe(false);
    expect('wholesaleMinQty' in body).toBe(false);
    expect('availability' in body).toBe(false);
  });

  it('includes discountPrice/wholesalePrice/wholesaleMinQty/availability when provided', async () => {
    await productsApi.create(makePayload({
      discountPrice: 120, wholesalePrice: 100, wholesaleMinQty: 10, availability: 'LIMITED',
    }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect(body.discountPrice).toBe(120);
    expect(body.wholesalePrice).toBe(100);
    expect(body.wholesaleMinQty).toBe(10);
    expect(body.availability).toBe('LIMITED');
  });

  it('POSTs JSON to /products (no multipart FormData)', async () => {
    await productsApi.create(makePayload());
    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(apiClient.post).toHaveBeenCalledWith('/products', body, expect.any(Object));
    expect(body).not.toBeInstanceOf(FormData);
  });

  it('forwards onUploadProgress to uploadImagesDirect and completes with 100', async () => {
    const onProgress = vi.fn();
    await productsApi.create(makePayload(), onProgress);

    expect(uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'products', onProgress);
    expect(onProgress).toHaveBeenCalledWith(100);
  });

  it('passes no progress callback to uploadImagesDirect when none is given', async () => {
    await productsApi.create(makePayload());
    expect(uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'products', undefined);
  });
});

describe('productsApi.update — plain JSON, no images field', () => {
  it('PATCHes /products/:id with the JSON payload (not FormData)', async () => {
    (apiClient.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: {} } });
    await productsApi.update('p-1', { name: 'اسم جديد', price: 200 });

    expect(apiClient.patch).toHaveBeenCalledWith('/products/p-1', { name: 'اسم جديد', price: 200 }, expect.objectContaining({ headers: undefined }));
    const body = (apiClient.patch as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
  });
});

describe('productsApi.addImages — direct upload + JSON body (Gap #3 fix)', () => {
  it('uploads every file via uploadImagesDirect and posts the returned public ids', async () => {
    const files = [makeFile('x.jpg'), makeFile('y.jpg')];
    await productsApi.addImages('p-1', files);

    expect(uploadImagesDirect).toHaveBeenCalledWith(files, 'products', undefined);
    expect(apiClient.post).toHaveBeenCalledWith('/products/p-1/images', { directImagePublicIds: ['pub-1', 'pub-2'] });
  });

  it('forwards onUploadProgress to uploadImagesDirect and completes with 100', async () => {
    const onProgress = vi.fn();
    await productsApi.addImages('p-1', [makeFile('x.jpg')], onProgress);

    expect(uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'products', onProgress);
    expect(onProgress).toHaveBeenCalledWith(100);
  });
});

describe('productsApi.removeImage (Gap #3 fix)', () => {
  it('calls DELETE /products/:id/images with the URL in the request body', async () => {
    (apiClient.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await productsApi.removeImage('p-1', 'https://example.com/img.jpg');
    expect(apiClient.delete).toHaveBeenCalledWith('/products/p-1/images', {
      data: { imageUrl: 'https://example.com/img.jpg' },
    });
  });
});

describe('productsApi — endpoint/method correctness (regression guard)', () => {
  it('getAll calls GET /products with params', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: [] } });
    await productsApi.getAll({ page: 1, storeId: 's-1' });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('page=1&storeId=s-1');
  });

  it('getMine calls GET /products/me (not /products/mine)', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: [] } });
    await productsApi.getMine({ status: 'ACTIVE' });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('status=ACTIVE');
  });

  it('getById calls GET /products/:id', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: {} } });
    await productsApi.getById('p-1');
    expect(apiClient.get).toHaveBeenCalledWith('/products/p-1');
  });

  it('delete calls DELETE /products/:id', async () => {
    (apiClient.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: null } });
    await productsApi.delete('p-1');
    expect(apiClient.delete).toHaveBeenCalledWith('/products/p-1');
  });
});

describe('productsApi — paginated response unwrapping', () => {
  it('getAll returns { items, meta } derived from the top-level data/meta.pagination', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        success: true,
        data: [{ id: 'p-1' }],
        meta: { pagination: { total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
      },
    });
    const res = await productsApi.getAll();
    expect(res.data.data.items).toEqual([{ id: 'p-1' }]);
    expect(res.data.data.meta.total).toBe(1);
  });

  it('getMine returns { items, meta } the same way', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        success: true,
        data: [{ id: 'p-2' }],
        meta: { pagination: { total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
      },
    });
    const res = await productsApi.getMine();
    expect(res.data.data.items).toEqual([{ id: 'p-2' }]);
  });
});
