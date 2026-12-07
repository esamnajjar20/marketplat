/** Coverage batch 31: entityImageOperations add/remove/reorder, lock re-checks, direct intents. */
jest.mock('../../src/shared/media/uploadImageBatch', () => ({ uploadImageBatch: jest.fn() }));
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({ extractCloudinaryPublicId: jest.fn(), cleanupUploadedImages: jest.fn(), deleteCloudinaryAsset: jest.fn() }));
jest.mock('../../src/shared/media/directImageUpload', () => ({ consumeDirectImageUploadIntents: jest.fn() }));
jest.mock('../../src/config/prisma', () => ({ prisma: { $transaction: jest.fn() } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import { createEntityImageOperations } from '../../src/shared/media/entityImageOperations';
import { uploadImageBatch } from '../../src/shared/media/uploadImageBatch';
import { extractCloudinaryPublicId, cleanupUploadedImages, deleteCloudinaryAsset } from '../../src/shared/media/cloudinaryHelpers';
import { consumeDirectImageUploadIntents } from '../../src/shared/media/directImageUpload';
import { prisma } from '../../src/config/prisma';
import { logger } from '../../src/shared/observability/logger';

const m = (f: unknown) => f as jest.Mock;
const repo = { findById: jest.fn(), addImages: jest.fn(), removeImage: jest.fn(), reorderImages: jest.fn() };
const withLock = jest.fn(async (_id: string, fn: () => Promise<unknown>) => fn());
const ops = createEntityImageOperations({ repository: repo as any, withLock: withLock as any, uploadFolder: 'products', maxImages: 4, entityLabel: 'product', notFoundCode: 'NF', notOwnedCode: 'NO' });
const ent = (images: string[], o: any = {}) => ({ id: 'e1', status: 'ACTIVE', images, ...o });
const own = () => true;
const rej = async (p: Promise<unknown>) => (await p.then(() => ({}), e => e)) as any;
const files = (n: number) => Array.from({ length: n }, () => ({}) as any);
const up = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `u${i}`, publicId: `p${i}` }));

beforeEach(() => {
  jest.resetAllMocks();
  withLock.mockImplementation(async (_id: string, fn: () => Promise<unknown>) => fn());
  m((prisma as any).$transaction).mockImplementation(async (fn: any) => fn({ tx: 1 }));
  m(extractCloudinaryPublicId).mockReturnValue('pub');
});

describe('findActiveOrThrow via every op', () => {
  it.each([['missing', null], ['deleted', ent(['a'], { status: 'DELETED' })]])('%s entity -> not found code', async (_n, e) => {
    repo.findById.mockResolvedValue(e);
    for (const call of [() => ops.addImages('e1', own, files(1)), () => ops.removeImage('e1', own, 'a'), () => ops.reorderImages('e1', own, ['a'])]) {
      const err = await rej(call()); expect(err.code).toBe('NF'); expect(err.message).toBe('product not found');
    }
  });
});

describe('addImages', () => {
  it('both direct uploads and files -> MIXED mode error', async () => {
    expect((await rej(ops.addImages('e1', own, files(1), up(1)))).code).toBe('MIXED_IMAGE_UPLOAD_MODES');
    expect(repo.findById).not.toHaveBeenCalled();
  });
  it('no images at all -> IMAGE_REQUIRED (files [] and directUploads [])', async () => {
    expect((await rej(ops.addImages('e1', own, []))).code).toBe('IMAGE_REQUIRED');
    expect((await rej(ops.addImages('e1', own, [], []))).code).toBe('IMAGE_REQUIRED');
  });
  it('not owner -> Forbidden with notOwnedCode', async () => {
    repo.findById.mockResolvedValue(ent(['a']));
    const e = await rej(ops.addImages('e1', () => false, files(1)));
    expect(e.code).toBe('NO'); expect(uploadImageBatch).not.toHaveBeenCalled();
  });
  it('pre-lock cap check', async () => {
    repo.findById.mockResolvedValue(ent(['a', 'b', 'c']));
    expect((await rej(ops.addImages('e1', own, files(2)))).message).toBe('A product can have at most 4 images');
    expect(withLock).not.toHaveBeenCalled();
  });
  it('ownership lost while waiting for the lock', async () => {
    repo.findById.mockResolvedValue(ent(['a']));
    const check = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect((await rej(ops.addImages('e1', check, files(1)))).code).toBe('NO');
    expect(uploadImageBatch).not.toHaveBeenCalled();
  });
  it('cap exceeded by a concurrent add (fresh read)', async () => {
    repo.findById.mockResolvedValueOnce(ent(['a'])).mockResolvedValueOnce(ent(['a', 'b', 'c', 'd']));
    expect((await rej(ops.addImages('e1', own, files(1)))).message).toMatch(/at most 4/);
    expect(uploadImageBatch).not.toHaveBeenCalled();
  });
  it('entity deleted while waiting for lock', async () => {
    repo.findById.mockResolvedValueOnce(ent(['a'])).mockResolvedValueOnce(ent(['a'], { status: 'DELETED' }));
    expect((await rej(ops.addImages('e1', own, files(1)))).code).toBe('NF');
  });
  it('multipart: uploads to the folder and persists urls (no tx)', async () => {
    repo.findById.mockResolvedValue(ent(['a']));
    m(uploadImageBatch).mockResolvedValue(up(2)); repo.addImages.mockResolvedValue({ done: 1 });
    await expect(ops.addImages('e1', own, files(2))).resolves.toEqual({ done: 1 });
    expect(uploadImageBatch).toHaveBeenCalledWith(expect.any(Array), 'products');
    expect(repo.addImages).toHaveBeenCalledWith('e1', ['u0', 'u1']);
    expect(withLock).toHaveBeenCalledWith('e1', expect.any(Function));
  });
  it('multipart persist failure cleans up uploaded assets', async () => {
    repo.findById.mockResolvedValue(ent(['a'])); m(uploadImageBatch).mockResolvedValue(up(2)); repo.addImages.mockRejectedValue(new Error('db'));
    await expect(ops.addImages('e1', own, files(2))).rejects.toThrow('db');
    expect(cleanupUploadedImages).toHaveBeenCalledWith(['p0', 'p1']);
  });
  it('direct uploads skip the batch uploader, and are NOT deleted on failure (may be reused)', async () => {
    repo.findById.mockResolvedValue(ent(['a'])); repo.addImages.mockRejectedValue(new Error('db'));
    await expect(ops.addImages('e1', own, [], up(1))).rejects.toThrow('db');
    expect(uploadImageBatch).not.toHaveBeenCalled(); expect(cleanupUploadedImages).not.toHaveBeenCalled();
  });
  it('direct uploads with intents consume them in the same transaction as the insert', async () => {
    repo.findById.mockResolvedValue(ent(['a'])); repo.addImages.mockResolvedValue({ ok: 1 });
    await expect(ops.addImages('e1', own, [], up(2), ['p0', 'p1'], 'owner', 'products')).resolves.toEqual({ ok: 1 });
    expect(consumeDirectImageUploadIntents).toHaveBeenCalledWith({ tx: 1 }, 'owner', 'products', ['p0', 'p1']);
    expect(repo.addImages).toHaveBeenCalledWith('e1', ['u0', 'u1'], 4, { tx: 1 });
  });
  it.each([
    ['missing owner', [up(1), ['p0'], undefined, 'products']], ['missing purpose', [up(1), ['p0'], 'o', undefined]], ['id/upload count mismatch', [up(2), ['p0'], 'o', 'products']],
  ])('incomplete intent metadata (%s) -> DIRECT_UPLOAD_INVALID, nothing written', async (_n, [uploads, ids, owner, purpose]: any) => {
    repo.findById.mockResolvedValue(ent(['a']));
    expect((await rej(ops.addImages('e1', own, [], uploads, ids, owner, purpose))).code).toBe('DIRECT_UPLOAD_INVALID');
    expect(repo.addImages).not.toHaveBeenCalled(); expect(cleanupUploadedImages).not.toHaveBeenCalled();
  });
  it('intent consumption failure aborts the insert and keeps direct assets', async () => {
    repo.findById.mockResolvedValue(ent(['a'])); m(consumeDirectImageUploadIntents).mockRejectedValue(new Error('used'));
    await expect(ops.addImages('e1', own, [], up(1), ['p0'], 'o', 'products')).rejects.toThrow('used');
    expect(repo.addImages).not.toHaveBeenCalled(); expect(cleanupUploadedImages).not.toHaveBeenCalled();
  });
  it('empty intent id list behaves like plain direct upload', async () => {
    repo.findById.mockResolvedValue(ent(['a'])); repo.addImages.mockResolvedValue({});
    await ops.addImages('e1', own, [], up(1), []);
    expect(repo.addImages).toHaveBeenCalledWith('e1', ['u0']); expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('uploading exactly up to the cap is allowed', async () => {
    repo.findById.mockResolvedValue(ent(['a', 'b'])); m(uploadImageBatch).mockResolvedValue(up(2)); repo.addImages.mockResolvedValue({});
    await expect(ops.addImages('e1', own, files(2))).resolves.toBeDefined();
  });
});

describe('removeImage', () => {
  const imgs = ['https://cdn/a.jpg', 'https://cdn/b.jpg'];
  it('not owner / image not in entity / last image', async () => {
    repo.findById.mockResolvedValue(ent(imgs));
    expect((await rej(ops.removeImage('e1', () => false, imgs[0]))).code).toBe('NO');
    expect((await rej(ops.removeImage('e1', own, 'https://cdn/zzz.jpg'))).message).toBe('Image not found in this product');
    repo.findById.mockResolvedValue(ent([imgs[0]]));
    const e = await rej(ops.removeImage('e1', own, imgs[0]));
    expect(e.code).toBe('MIN_IMAGES_REQUIRED'); expect(e.message).toMatch(/Cannot remove the last image/);
    expect(withLock).not.toHaveBeenCalled();
  });
  it('TOCTOU: fresh read inside the lock re-applies every guard', async () => {
    repo.findById.mockResolvedValueOnce(ent(imgs)).mockResolvedValueOnce(ent([imgs[0]]));
    expect((await rej(ops.removeImage('e1', own, imgs[0]))).code).toBe('MIN_IMAGES_REQUIRED');
    repo.findById.mockResolvedValueOnce(ent(imgs)).mockResolvedValueOnce(ent([imgs[1], 'https://cdn/c.jpg']));
    expect((await rej(ops.removeImage('e1', own, imgs[0]))).message).toBe('Image not found in this product');
    const check = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    repo.findById.mockResolvedValue(ent(imgs));
    expect((await rej(ops.removeImage('e1', check, imgs[0]))).code).toBe('NO');
    expect(repo.removeImage).not.toHaveBeenCalled();
  });
  it('deletes the Cloudinary asset then removes the record', async () => {
    repo.findById.mockResolvedValue(ent(imgs)); repo.removeImage.mockResolvedValue({ r: 1 });
    await expect(ops.removeImage('e1', own, imgs[0])).resolves.toEqual({ r: 1 });
    expect(extractCloudinaryPublicId).toHaveBeenCalledWith(imgs[0]);
    expect(deleteCloudinaryAsset).toHaveBeenCalledWith('pub', 'image');
    expect(repo.removeImage).toHaveBeenCalledWith('e1', imgs[0]);
  });
  it('no public id (non-Cloudinary url) skips deletion', async () => {
    m(extractCloudinaryPublicId).mockReturnValue(null);
    repo.findById.mockResolvedValue(ent(imgs)); repo.removeImage.mockResolvedValue({});
    await ops.removeImage('e1', own, imgs[0]);
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled(); expect(repo.removeImage).toHaveBeenCalled();
  });
  it.each([['delete rejects', () => m(deleteCloudinaryAsset).mockRejectedValue(new Error('cld'))], ['extract throws', () => m(extractCloudinaryPublicId).mockImplementation(() => { throw new Error('bad url'); })]])('%s: warns about the orphan and still removes the record', async (_n, arm) => {
    arm(); repo.findById.mockResolvedValue(ent(imgs)); repo.removeImage.mockResolvedValue({ ok: 1 });
    await expect(ops.removeImage('e1', own, imgs[0])).resolves.toEqual({ ok: 1 });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('orphaned asset'), expect.objectContaining({ entityId: 'e1', imageUrl: imgs[0] }));
  });
});

describe('reorderImages', () => {
  const imgs = ['a', 'b', 'c'];
  it('not owner', async () => { repo.findById.mockResolvedValue(ent(imgs)); expect((await rej(ops.reorderImages('e1', () => false, imgs))).code).toBe('NO'); });
  it.each([['partial list', ['a', 'b']], ['foreign url', ['a', 'b', 'x']], ['duplicate swap', ['a', 'a', 'b']], ['extra', ['a', 'b', 'c', 'd']], ['empty', []]])('%s -> IMAGES_MISMATCH', async (_n, list) => {
    repo.findById.mockResolvedValue(ent(imgs));
    expect((await rej(ops.reorderImages('e1', own, list))).code).toBe('IMAGES_MISMATCH');
    expect(repo.reorderImages).not.toHaveBeenCalled();
  });
  it('unchanged order is a no-op (no lock, no write)', async () => {
    const e = ent(imgs); repo.findById.mockResolvedValue(e);
    expect(await ops.reorderImages('e1', own, [...imgs])).toBe(e);
    expect(withLock).not.toHaveBeenCalled(); expect(repo.reorderImages).not.toHaveBeenCalled();
  });
  it('reorders under the lock', async () => {
    repo.findById.mockResolvedValue(ent(imgs)); repo.reorderImages.mockResolvedValue({ re: 1 });
    await expect(ops.reorderImages('e1', own, ['c', 'a', 'b'])).resolves.toEqual({ re: 1 });
    expect(withLock).toHaveBeenCalledWith('e1', expect.any(Function)); expect(repo.reorderImages).toHaveBeenCalledWith('e1', ['c', 'a', 'b']);
  });
  it('fresh re-check: ownership lost, deleted, or images changed while waiting', async () => {
    const check = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    repo.findById.mockResolvedValue(ent(imgs));
    expect((await rej(ops.reorderImages('e1', check, ['c', 'a', 'b']))).code).toBe('NO');
    repo.findById.mockResolvedValueOnce(ent(imgs)).mockResolvedValueOnce(ent(imgs, { status: 'DELETED' }));
    expect((await rej(ops.reorderImages('e1', own, ['c', 'a', 'b']))).code).toBe('NF');
    repo.findById.mockResolvedValueOnce(ent(imgs)).mockResolvedValueOnce(ent(['a', 'b']));
    expect((await rej(ops.reorderImages('e1', own, ['c', 'a', 'b']))).code).toBe('IMAGES_MISMATCH');
    expect(repo.reorderImages).not.toHaveBeenCalled();
  });
});
