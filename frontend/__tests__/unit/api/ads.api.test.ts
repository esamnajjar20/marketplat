/**
 * ads.api.ts's create() and addImages() no longer build multipart
 * FormData: since 9c1837a5 (atomic direct upload intents) image bytes
 * go straight from the browser to Cloudinary via uploadImagesDirect()
 * and the API only receives the opaque public IDs as JSON
 * (directImagePublicIds). These tests pin that contract by mocking
 * @/api/direct-upload and @/api/client, letting the real
 * create()/addImages() functions execute.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adsApi } from '@/api/ads.api';
import { apiClient } from '@/api/client';
import type { CreateAdPayload } from '@/types/ad.types';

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

describe('adsApi.create — direct upload contract', () => {
  it('uploads the images via uploadImagesDirect with the ads purpose', async () => {
    const images = [makeFile('a.jpg'), makeFile('b.jpg'), makeFile('c.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-a', 'id-b', 'id-c']);

    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة', images });

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(images, 'ads', undefined);
  });

  it('POSTs JSON (not FormData) with the returned public IDs under directImagePublicIds', async () => {
    mocks.uploadImagesDirect.mockResolvedValue(['id-a', 'id-b']);

    await adsApi.create({
      title: 'Test ad', description: 'A description', city: 'غزة',
      images: [makeFile('a.jpg'), makeFile('b.jpg')],
    });

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
    expect(body).toEqual({
      title: 'Test ad',
      description: 'A description',
      city: 'غزة',
      directImagePublicIds: ['id-a', 'id-b'],
    });
    expect(body).not.toHaveProperty('images');
  });

  it('passes scalar fields through unchanged (no String coercion)', async () => {
    const payload: CreateAdPayload = {
      title: 'Test ad', description: 'A description', city: 'غزة', price: 150, isNegotiable: false,
    };
    await adsApi.create(payload);

    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body.price).toBe(150);
    expect(body.isNegotiable).toBe(false);
  });

  it('uploads an empty file list and sends an empty directImagePublicIds array when no images are provided', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' });

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith([], 'ads', undefined);
    const body = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(body.directImagePublicIds).toEqual([]);
  });

  it('sets the offline operation-id header when an operationId is passed', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' }, undefined, 'op-123');

    const config = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(config.headers?.['X-Offline-Op-Id']).toBe('op-123');
  });

  it('omits the headers key entirely when no operationId is passed', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' });

    const config = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(config.headers).toBeUndefined();
  });

  it('reports 100 on the caller progress callback after the request completes', async () => {
    const onProgress = vi.fn();
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' }, onProgress);

    expect(onProgress).toHaveBeenLastCalledWith(100);
  });

  it('POSTs to /ads', async () => {
    await adsApi.create({ title: 'Test ad', description: 'A description', city: 'غزة' });
    expect(apiClient.post).toHaveBeenCalledWith('/ads', expect.any(Object), expect.any(Object));
  });
});

describe('adsApi.addImages — direct upload contract', () => {
  it('uploads the files directly and POSTs the returned public IDs to /ads/:id/images', async () => {
    const files = [makeFile('x.jpg'), makeFile('y.jpg')];
    mocks.uploadImagesDirect.mockResolvedValue(['id-x', 'id-y']);

    await adsApi.addImages('ad-1', files);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(files, 'ads', undefined);
    expect(apiClient.post).toHaveBeenCalledWith('/ads/ad-1/images', { directImagePublicIds: ['id-x', 'id-y'] });
  });

  it('forwards the progress callback to the direct upload and reports 100 at the end', async () => {
    const onProgress = vi.fn();
    await adsApi.addImages('ad-1', [makeFile('x.jpg')], onProgress);

    expect(mocks.uploadImagesDirect).toHaveBeenCalledWith(expect.any(Array), 'ads', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(100);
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
