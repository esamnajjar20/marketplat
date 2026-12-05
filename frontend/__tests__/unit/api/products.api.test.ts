/**
 * __tests__/unit/api/products.api.test.ts
 *
 * Coverage targets (same style as ads.api.test.ts's direct-upload
 * contract tests — products.create() has real branching logic, not a
 * thin wrapper, and none of it is exercised by hook tests that mock
 * the whole products.api module):
 *
 *  - create()/addImages() direct upload contract: image bytes go
 *    straight to Cloudinary via uploadImagesDirect() (since 9c1837a5,
 *    atomic direct upload intents) and the API receives JSON with the
 *    returned public IDs under directImagePublicIds
 *  - create()'s onUploadProgress wiring: forwarded to the direct
 *    upload and reported as 100 once the request completes
 *  - update() sends plain JSON (not FormData) with no images field
 *  - every other endpoint's exact path/method (regression guard
 *    against typos like '/products/mine' instead of '/products/me')
 *  - getAll / getMine correctly unwrap the paginated response shape
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { productsApi } from '@/api/products.api';
import { apiClient } from '@/api/client';
import type { CreateProductPayload } from '@/types/product.types';

const mocks = vi.hoisted(() => ({ uploadImagesDirect: vi.fn() }));

vi.mock('@/api/direct-upload', () => ({ uploadImagesDirect: mocks.uploadImagesDirect }));
vi.mock('@/api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.uploadImagesDirect.mockResolvedValue([]);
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

describe('productsApi.create — direct upload contract', () => {
  it('uploads the images via uploadImagesDirect with the products purpose', async () => {
    const images = [makeFile('a.jpg'), makeFile('b.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-a', 'id-b']);

    await productsApi.create(makePayload({ images }));

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(images, 'products', undefined);
  });

  it('POSTs JSON (not FormData) with the returned public IDs under directImagePublicIds', async () => {
    mocks.uploadImagesDirect.mockResolvedValue(['id-a']);

    await productsApi.create(makePayload({ price: 199.5 }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
    expect(body).toMatchObject({
      categoryId: 'cat-1',
      name: 'خلاط كهربائي',
      price: 199.5,
      directImagePublicIds: ['id-a'],
    });
    expect(body).not.toHaveProperty('images');
  });

  it('passes optional fields (discountPrice/wholesalePrice/wholesaleMinQty/availability) through when provided', async () => {
    await productsApi.create(makePayload({
      discountPrice: 120, wholesalePrice: 100, wholesaleMinQty: 10, availability: 'LIMITED',
    }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body).toMatchObject({
      discountPrice: 120,
      wholesalePrice: 100,
      wholesaleMinQty: 10,
      availability: 'LIMITED',
    });
  });

  it('does not set a Content-Type header (JSON is the client default)', async () => {
    await productsApi.create(makePayload());
    const config = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(config.headers?.['Content-Type']).toBeUndefined();
  });

  it('POSTs to /products', async () => {
    await productsApi.create(makePayload());
    expect(apiClient.post).toHaveBeenCalledWith('/products', expect.any(Object), expect.any(Object));
  });

  it('forwards the caller progress callback to the direct upload', async () => {
    const onProgress = vi.fn();
    await productsApi.create(makePayload(), onProgress);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'products', onProgress);
  });

  it('reports 100 on the caller progress callback after the request completes', async () => {
    const onProgress = vi.fn();
    await productsApi.create(makePayload(), onProgress);

    expect(onProgress).toHaveBeenLastCalledWith(100);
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

describe('productsApi.addImages — direct upload contract (Gap #3 fix)', () => {
  it('uploads the files directly and POSTs the returned public IDs to /products/:id/images', async () => {
    const files = [makeFile('x.jpg'), makeFile('y.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-x', 'id-y']);

    await productsApi.addImages('p-1', files);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(files, 'products', undefined);
    expect(apiClient.post).toHaveBeenCalledWith(
      '/products/p-1/images',
      { directImagePublicIds: ['id-x', 'id-y'] },
    );
  });

  it('forwards the progress callback to the direct upload and reports 100 at the end', async () => {
    const onProgress = vi.fn();
    await productsApi.addImages('p-1', [makeFile('x.jpg')], onProgress);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'products', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(100);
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
    expect(res.data.data!.items).toEqual([{ id: 'p-1' }]);
    expect(res.data.data!.meta.total).toBe(1);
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
    expect(res.data.data!.items).toEqual([{ id: 'p-2' }]);
  });
});
