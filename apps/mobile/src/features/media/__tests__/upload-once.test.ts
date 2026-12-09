import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import {
  UPLOAD_REUSE_TTL_MS,
  _resetUploadOnceForTests,
  dropUploadedImagesOnIntentError,
  forgetUploadedImages,
  uploadImagesOnce,
} from '@/features/media/upload-once';

const imgs = [{ uri: 'file:///a.jpg', fileName: 'a.jpg', mimeType: 'image/jpeg' }];

beforeEach(() => _resetUploadOnceForTests());

describe('uploadImagesOnce', () => {
  it('uploads once per operation key and reuses the ids on retry', async () => {
    const upload = vi.fn(async () => ['p1']);
    expect(await uploadImagesOnce('ads:op1', imgs, upload)).toEqual(['p1']);
    expect(await uploadImagesOnce('ads:op1', imgs, upload)).toEqual(['p1']);
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it('uploads again when the photos changed', async () => {
    const upload = vi.fn(async () => ['p1']);
    await uploadImagesOnce('ads:op1', imgs, upload);
    await uploadImagesOnce('ads:op1', [{ ...imgs[0], uri: 'file:///b.jpg' }], upload);
    expect(upload).toHaveBeenCalledTimes(2);
  });
  it('uploads again after the reuse window or after forget', async () => {
    const upload = vi.fn(async () => ['p1']);
    const t0 = 1_000_000;
    await uploadImagesOnce('k', imgs, upload, t0);
    await uploadImagesOnce('k', imgs, upload, t0 + UPLOAD_REUSE_TTL_MS + 1);
    forgetUploadedImages('k');
    await uploadImagesOnce('k', imgs, upload, t0 + UPLOAD_REUSE_TTL_MS + 2);
    expect(upload).toHaveBeenCalledTimes(3);
  });
  it('never caches without an operation key', async () => {
    const upload = vi.fn(async () => ['p1']);
    await uploadImagesOnce(undefined, imgs, upload);
    await uploadImagesOnce(undefined, imgs, upload);
    expect(upload).toHaveBeenCalledTimes(2);
  });
  it('drops the ids when the server says the upload intents are unusable', async () => {
    const upload = vi.fn(async () => ['p1']);
    await uploadImagesOnce('k', imgs, upload);
    dropUploadedImagesOnIntentError('k', new ApiError('x', 400, undefined, 'DIRECT_UPLOAD_ALREADY_CONSUMED'));
    await uploadImagesOnce('k', imgs, upload);
    expect(upload).toHaveBeenCalledTimes(2);
  });
  it('keeps the ids on an unrelated error', async () => {
    const upload = vi.fn(async () => ['p1']);
    await uploadImagesOnce('k', imgs, upload);
    dropUploadedImagesOnIntentError('k', new ApiError('boom', 503));
    await uploadImagesOnce('k', imgs, upload);
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
