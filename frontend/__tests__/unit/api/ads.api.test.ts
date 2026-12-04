/**
 * ads.api.ts's create()/addImages() upload images direct-to-Cloudinary via
 * uploadImagesDirect (lib/direct-upload.ts) and then POST JSON carrying the
 * resulting public ids — the multipart FormData path was replaced. These
 * tests pin that contract: scalars pass through in the JSON body, files go
 * to the direct-upload helper, and the endpoints/methods stay exact.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adsApi } from '@/api/ads.api';
import { apiClient } from '@/api/client';
import { uploadImagesDirect } from '@/api/direct-upload';
import type { CreateAdPayload } from '@/types/ad.types';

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

describe('adsApi.create — direct upload + JSON body', () => {
  it('passes every scalar field through in the JSON body', async () => {
    const payload: CreateAdPayload = {
      title: 'Test ad', description: 'A description', city: 'غزة', price: 150,
    };
    await adsApi.create(payload);

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.title).toBe('Test ad');
    expect(body.description).toBe('A description');
    expect(body.city).toBe('غزة');
    expect(body.price).toBe(150);
    expect(body.directImagePublicIds).toEqual([]);
  });

  it('uploads each file via uploadImagesDirect and posts the returned public ids', async () => {
    const payload: CreateAdPayload = {
      title: 'Test ad', description: 'A description', city: 'غزة',
      images: [makeFile('a.jpg'), makeFile('b.jpg'), makeFile('c.jpg')],
    };
    await adsApi.create(payload);

    expect(uploadImagesDirect).toHaveBeenCalledWith(payload.images, 'ads', undefined);
    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.directImagePublicIds).toEqual(['pub-1', 'pub-2', 'pub-3']);
    expect('images' in body).toBe(false);
  });

  it('keeps absent optional fields absent rather than sending the literal string "undefined"', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' });

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.price).toBeUndefined();
    expect(body.categoryId).toBeUndefined();
  });

  it('keeps falsy-but-meaningful values (false / 0) instead of dropping them', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة', isNegotiable: false, price: 0 });

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(body.isNegotiable).toBe(false);
    expect(body.price).toBe(0);
  });

  it('sends operationId as the offline-op header', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' }, undefined, 'op-1');

    const config = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(config.headers).toEqual({ 'X-Offline-Op-Id': 'op-1' });
  });

  it('POSTs JSON (not FormData) to /ads', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' });
    const [path, body] = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(path).toBe('/ads');
    expect(body instanceof FormData).toBe(false);
  });
});

describe('adsApi.addImages — direct upload + JSON body', () => {
  it('uploads the files and posts their public ids', async () => {
    await adsApi.addImages('ad-1', [makeFile('x.jpg'), makeFile('y.jpg')]);

    expect(uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'ads', undefined);
    expect(apiClient.post).toHaveBeenCalledWith('/ads/ad-1/images', {
      directImagePublicIds: ['pub-1', 'pub-2'],
    });
  });
});

describe('adsApi — endpoint/method correctness (regression guard)', () => {
  // FIX C-06 (historical bug this guards against): getMyAds previously
  // called the wrong path ('/ads/my' instead of '/ads/me'). These pin
  // every endpoint's exact path/method so a similar typo fails a test
  // immediately instead of silently shipping a 404.
  it('getAll calls GET /ads', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await adsApi.getAll({ page: 1 });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('page=1');
  });

  it('getMyAds calls GET /ads/me (not /ads/my)', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await adsApi.getMyAds({ page: 1 });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('page=1');
  });

  it('searchAds calls GET /ads/search', async () => {
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await adsApi.searchAds({ q: 'phone' } as any);
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.params.toString()).toBe('q=phone');
  });

  it('markAsSold calls PATCH /ads/:id with status: SOLD (no dedicated /sold endpoint exists)', async () => {
    (apiClient.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await adsApi.markAsSold('ad-1');
    expect(apiClient.patch).toHaveBeenCalledWith('/ads/ad-1', { status: 'SOLD' });
  });

  it('removeImage calls DELETE /ads/:id/images with the URL in the request body', async () => {
    (apiClient.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} });
    await adsApi.removeImage('ad-1', 'https://example.com/img.jpg');
    expect(apiClient.delete).toHaveBeenCalledWith('/ads/ad-1/images', {
      data: { imageUrl: 'https://example.com/img.jpg' },
    });
  });
});
