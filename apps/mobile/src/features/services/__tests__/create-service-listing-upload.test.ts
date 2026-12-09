/**
 * create-service-listing-upload.test.ts
 *
 * Regression coverage for the duplicate-Cloudinary-upload fix: retrying
 * createMyServiceListing with the same offline operation id must reuse the
 * first attempt's direct-upload public IDs instead of uploading the same
 * images again (the server treats a replayed (opId, publicIds) pair as
 * idempotent and returns the original listing).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  uploadMobileImagesDirect: vi.fn(),
}));
const { apiRequest, uploadMobileImagesDirect } = mocks;

vi.mock('@/api/client', () => ({
  apiRequest: mocks.apiRequest,
  ApiError: class ApiError extends Error {
    status?: number;
    constructor(message: string, status?: number) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock('@/features/media/direct-upload.api', () => ({
  uploadMobileImagesDirect: mocks.uploadMobileImagesDirect,
}));

vi.mock('@/storage/entity-create-outbox', () => ({
  cacheOfflineCreationReferenceData: vi.fn(),
  readOfflineCreationReferenceData: vi.fn(),
}));

vi.mock('@/storage/public-cache', () => ({
  deletePublicCacheEntriesByPrefix: vi.fn(async () => undefined),
  deletePublicCacheEntry: vi.fn(async () => undefined),
  readPublicCache: vi.fn(async () => null),
  writePublicCache: vi.fn(async () => undefined),
}));

vi.mock('@/lib/offline-cache-policy', () => ({
  canUseStaleCacheAfterReadFailure: vi.fn(() => false),
}));

import { createMyServiceListing, type ServiceListingWriteInput } from '../services.api';

const input: ServiceListingWriteInput = {
  serviceTypeId: 'type-1',
  categoryId: 'cat-1',
  title: 'خدمة اختبار',
  description: 'وصف خدمة الاختبار',
  pricingType: 'FIXED',
  price: 100,
  serviceLocation: 'AT_CUSTOMER',
};

const images = [
  { uri: 'file:///img-1.jpg', fileName: 'img-1.jpg', mimeType: 'image/jpeg', fileSize: 1000 },
];

describe('createMyServiceListing direct uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uploadMobileImagesDirect.mockResolvedValue(['cloud/pub-1']);
  });

  it('reuses the first attempt public IDs when the same operation id is retried', async () => {
    apiRequest.mockRejectedValueOnce(new Error('network down'));
    await expect(createMyServiceListing(input, 'token', 'csrf', 'op-1', images)).rejects.toThrow('network down');

    apiRequest.mockResolvedValueOnce({ success: true, data: { id: 'svc-1', title: input.title } });
    const created = await createMyServiceListing(input, 'token', 'csrf', 'op-1', images);

    expect(created.id).toBe('svc-1');
    expect(uploadMobileImagesDirect).toHaveBeenCalledTimes(1);
    const retryBody = JSON.parse(apiRequest.mock.calls[1][1].body as string);
    expect(retryBody.directImagePublicIds).toEqual(['cloud/pub-1']);
    expect(apiRequest.mock.calls[1][1].headers['X-Offline-Op-Id']).toBe('op-1');
  });

  it('re-uploads when the images changed between attempts of the same operation id', async () => {
    apiRequest.mockRejectedValueOnce(new Error('network down'));
    await expect(createMyServiceListing(input, 'token', 'csrf', 'op-2', images)).rejects.toThrow('network down');

    uploadMobileImagesDirect.mockResolvedValueOnce(['cloud/pub-2']);
    apiRequest.mockResolvedValueOnce({ success: true, data: { id: 'svc-2', title: input.title } });
    const changedImages = [...images, { uri: 'file:///img-2.jpg', fileName: 'img-2.jpg', mimeType: 'image/jpeg', fileSize: 2000 }];
    await createMyServiceListing(input, 'token', 'csrf', 'op-2', changedImages);

    expect(uploadMobileImagesDirect).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(apiRequest.mock.calls[1][1].body as string);
    expect(retryBody.directImagePublicIds).toEqual(['cloud/pub-2']);
  });

  it('uploads on every call when no offline operation id is provided', async () => {
    apiRequest.mockResolvedValue({ success: true, data: { id: 'svc-3', title: input.title } });
    await createMyServiceListing(input, 'token', 'csrf', undefined, images);
    await createMyServiceListing(input, 'token', 'csrf', undefined, images);

    expect(uploadMobileImagesDirect).toHaveBeenCalledTimes(2);
  });

  it('clears the cached public IDs after a successful create', async () => {
    apiRequest.mockResolvedValue({ success: true, data: { id: 'svc-4', title: input.title } });
    await createMyServiceListing(input, 'token', 'csrf', 'op-3', images);
    await createMyServiceListing(input, 'token', 'csrf', 'op-3', images);

    expect(uploadMobileImagesDirect).toHaveBeenCalledTimes(2);
  });
});
