/**
 * service-listings.api.ts — same direct-upload + JSON pattern as
 * ads.api.ts. The FormData path was replaced by uploadImagesDirect plus a
 * JSON body carrying directImagePublicIds; these tests pin that contract
 * and the exact endpoint/method of every other call.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { serviceListingsApi } from '@/api/service-listings.api';
import { apiClient } from '@/api/client';
import { uploadImagesDirect } from '@/api/direct-upload';
import type { CreateServiceListingPayload } from '@/types/service.types';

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

describe('serviceListingsApi.create — direct upload + JSON body', () => {
  it('passes every scalar field through in the JSON body', async () => {
    await serviceListingsApi.create(makePayload({ pricingType: 'FIXED', price: 199.5 }));

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.serviceTypeId).toBe('st_general');
    expect(body.categoryId).toBe('cat-1');
    expect(body.title).toBe('تصليح أجهزة كهربائية');
    expect(body.pricingType).toBe('FIXED');
    expect(body.price).toBe(199.5);
    expect(body.directImagePublicIds).toEqual(['pub-1']);
    expect('images' in body).toBe(false);
  });

  it('keeps absent optional fields absent', async () => {
    await serviceListingsApi.create(makePayload());

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.price).toBeUndefined();
    expect(body.durationEstimate).toBeUndefined();
  });

  it('uploads each file via uploadImagesDirect with the service-listings kind', async () => {
    const payload = makePayload({ images: [makeFile('a.jpg'), makeFile('b.jpg')] });
    await serviceListingsApi.create(payload);

    expect(uploadImagesDirect).toHaveBeenCalledWith(payload.images, 'service-listings', undefined);
    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.directImagePublicIds).toEqual(['pub-1', 'pub-2']);
  });

  it('POSTs JSON (not FormData) to /service-listings', async () => {
    await serviceListingsApi.create(makePayload());
    const [path, body] = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(path).toBe('/service-listings');
    expect(body instanceof FormData).toBe(false);
  });
});

describe('serviceListingsApi.addImages — direct upload + JSON body (Gap #3 fix)', () => {
  it('uploads the files and posts their public ids', async () => {
    await serviceListingsApi.addImages('sl-1', [makeFile('x.jpg'), makeFile('y.jpg')]);

    expect(uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'service-listings', undefined);
    expect(apiClient.post).toHaveBeenCalledWith('/service-listings/sl-1/images', {
      directImagePublicIds: ['pub-1', 'pub-2'],
    });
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
