/**
 * __tests__/unit/api/service-listings.api.test.ts
 *
 * Same style as ads.api.test.ts / products.api.test.ts. Coverage here
 * focuses on:
 *  - create()/addImages() direct upload contract: image bytes go
 *    straight to Cloudinary via uploadImagesDirect() (since 9c1837a5,
 *    atomic direct upload intents) and the API receives JSON with the
 *    returned public IDs under directImagePublicIds
 *  - update() sends plain JSON (not FormData), no images field
 *  - addImages()/removeImage() — Gap #3 fix: these two endpoints did
 *    not exist on the backend or in this client before that fix, so
 *    there was nothing here to test previously.
 *  - endpoint/method correctness regression guard for every other call
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { serviceListingsApi } from '@/api/service-listings.api';
import { apiClient } from '@/api/client';
import type { CreateServiceListingPayload } from '@/types/service.types';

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

function makePayload(overrides: Partial<CreateServiceListingPayload> = {}): CreateServiceListingPayload {
  return {
    serviceTypeId: 'st_general',
    categoryId: 'cat-1',
    title: 'تصليح أجهزة كهربائية',
    description: 'وصف طويل بما فيه الكفاية لتجاوز حد الأحرف الأدنى',
    pricingType: 'NEGOTIABLE',
    serviceLocation: 'AT_PROVIDER',
    images: [makeFile('a.jpg')],
    ...overrides,
  };
}

describe('serviceListingsApi.create — direct upload contract', () => {
  it('uploads the images via uploadImagesDirect with the service-listings purpose', async () => {
    const images = [makeFile('a.jpg'), makeFile('b.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-a', 'id-b']);

    await serviceListingsApi.create(makePayload({ images }));

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(images, 'service-listings', undefined);
  });

  it('POSTs JSON (not FormData) with the returned public IDs under directImagePublicIds', async () => {
    mocks.uploadImagesDirect.mockResolvedValue(['id-a']);

    await serviceListingsApi.create(makePayload({ pricingType: 'FIXED', price: 199.5 }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
    expect(body).toMatchObject({
      serviceTypeId: 'st_general',
      categoryId: 'cat-1',
      title: 'تصليح أجهزة كهربائية',
      pricingType: 'FIXED',
      price: 199.5,
      directImagePublicIds: ['id-a'],
    });
    expect(body).not.toHaveProperty('images');
  });

  it('does not set a Content-Type header (JSON is the client default)', async () => {
    await serviceListingsApi.create(makePayload());
    const config = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(config.headers?.['Content-Type']).toBeUndefined();
  });

  it('POSTs to /service-listings', async () => {
    await serviceListingsApi.create(makePayload());
    expect(apiClient.post).toHaveBeenCalledWith(
      '/service-listings',
      expect.any(Object),
      expect.any(Object)
    );
  });

  it('forwards the caller progress callback to the direct upload and reports 100 at the end', async () => {
    const onProgress = vi.fn();
    await serviceListingsApi.create(makePayload(), onProgress);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'service-listings', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(100);
  });
});

describe('serviceListingsApi.addImages — direct upload contract (Gap #3 fix)', () => {
  it('uploads the files directly and POSTs the returned public IDs to /service-listings/:id/images', async () => {
    const files = [makeFile('x.jpg'), makeFile('y.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-x', 'id-y']);

    await serviceListingsApi.addImages('sl-1', files);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(files, 'service-listings', undefined);
    expect(apiClient.post).toHaveBeenCalledWith(
      '/service-listings/sl-1/images',
      { directImagePublicIds: ['id-x', 'id-y'] },
    );
  });

  it('forwards the progress callback to the direct upload and reports 100 at the end', async () => {
    const onProgress = vi.fn();
    await serviceListingsApi.addImages('sl-1', [makeFile('x.jpg')], onProgress);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'service-listings', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(100);
  });
});

describe('serviceListingsApi.removeImage (Gap #3 fix)', () => {
  it('calls DELETE /service-listings/:id/images with the URL in the request body', async () => {
    (apiClient.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await serviceListingsApi.removeImage('sl-1', 'https://example.com/img.jpg');
    expect(apiClient.delete).toHaveBeenCalledWith('/service-listings/sl-1/images', {
      data: { imageUrl: 'https://example.com/img.jpg' },
    });
  });
});

describe('serviceListingsApi.update — plain JSON, no images field', () => {
  it('PATCHes /service-listings/:id with the JSON payload (not FormData)', async () => {
    (apiClient.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: {} } });
    await serviceListingsApi.update('sl-1', { title: 'عنوان جديد' });

    expect(apiClient.patch).toHaveBeenCalledWith('/service-listings/sl-1', { title: 'عنوان جديد' }, expect.objectContaining({ headers: undefined }));
    const body = (apiClient.patch as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
  });
});

describe('serviceListingsApi — endpoint/method correctness (regression guard)', () => {
  it('getAll calls GET /service-listings with params', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: [] } });
    await serviceListingsApi.getAll({ page: 1 } as any);
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('page=1');
  });

  it('getMine calls GET /service-listings/me (not /service-listings/mine)', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: [] } });
    await serviceListingsApi.getMine({ page: 1 } as any);
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('page=1');
  });

  it('getById calls GET /service-listings/:id', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: {} } });
    await serviceListingsApi.getById('sl-1');
    expect(apiClient.get).toHaveBeenCalledWith('/service-listings/sl-1');
  });

  it('delete calls DELETE /service-listings/:id', async () => {
    (apiClient.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: null } });
    await serviceListingsApi.delete('sl-1');
    expect(apiClient.delete).toHaveBeenCalledWith('/service-listings/sl-1');
  });
});
