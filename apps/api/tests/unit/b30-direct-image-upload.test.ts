/** Coverage batch 30: directImageUpload config guard, count limits, prune, consume, resolve validation. */
import { createHash } from 'node:crypto';
const mockEnv = { cloudinary: { isConfigured: true, cloudName: 'cn', apiKey: 'k', apiSecret: 's' } };
jest.mock('../../src/config/env', () => ({ env: mockEnv }));
jest.mock('../../src/config/prisma', () => ({ prisma: { directUploadIntent: { createMany: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() } } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('cloudinary', () => ({ v2: { utils: { api_sign_request: jest.fn(() => 'sig') }, api: { resource: jest.fn() } } }));

import { MAX_IMAGE_SIZE_BYTES, MAX_IMAGES_PER_ENTITY } from '../../src/config/limits';

const load = () => {
  let mod: any; let deps: any;
  jest.isolateModules(() => {
    mod = require('../../src/shared/media/directImageUpload');
    deps = { prisma: require('../../src/config/prisma').prisma, cld: require('cloudinary').v2, logger: require('../../src/shared/observability/logger').logger };
  });
  deps.prisma.directUploadIntent.createMany.mockResolvedValue({ count: 1 });
  deps.prisma.directUploadIntent.deleteMany.mockResolvedValue({ count: 0 });
  return { ...mod, ...deps };
};
const token = (u: string) => createHash('sha256').update(u).digest('hex').slice(0, 24);
const pid = (u: string, purpose: string, n = 0) => `classifieds/${purpose}/mp_${token(u)}_${String(n).padStart(32, 'a')}`;
const rej = async (p: Promise<unknown>) => (await p.then(() => ({}), e => e)) as any;

beforeEach(() => { jest.clearAllMocks(); mockEnv.cloudinary.isConfigured = true; });

describe('createDirectImageUploadIntents', () => {
  it('unconfigured -> 503 before anything else', async () => {
    mockEnv.cloudinary.isConfigured = false;
    const m = load();
    expect((await rej(m.createDirectImageUploadIntents('u', 'ads', 1))).statusCode).toBe(503);
    expect(m.prisma.directUploadIntent.createMany).not.toHaveBeenCalled();
  });
  it.each([[0], [-1], [1.5], [NaN], [MAX_IMAGES_PER_ENTITY + 1]])('invalid count %s for ads', async n => {
    const m = load();
    expect((await rej(m.createDirectImageUploadIntents('u', 'ads', n))).code).toBe('INVALID_UPLOAD_COUNT');
  });
  it('requests purpose is capped at 5', async () => {
    const m = load();
    expect((await rej(m.createDirectImageUploadIntents('u', 'requests', 6))).code).toBe('INVALID_UPLOAD_COUNT');
    await expect(m.createDirectImageUploadIntents('u', 'requests', 5)).resolves.toHaveLength(5);
  });
  it.each(['ads', 'products', 'service-listings', 'requests'])('signs %s intents with owner/purpose tags', async purpose => {
    const m = load();
    const [i] = await m.createDirectImageUploadIntents('user-9', purpose, 1);
    expect(i.publicId).toMatch(new RegExp(`^classifieds/${purpose}/mp_${token('user-9')}_[a-f0-9]{32}$`));
    expect(i.tags).toBe(`marketplat_direct_upload,marketplat_owner_${token('user-9')},marketplat_purpose_${purpose}`);
    expect(i).toMatchObject({ overwrite: false, signature: 'sig', apiKey: 'k', cloudName: 'cn', uploadUrl: 'https://api.cloudinary.com/v1_1/cn/image/upload' });
    expect(m.cld.utils.api_sign_request).toHaveBeenCalledWith(expect.objectContaining({ public_id: i.publicId, overwrite: false, tags: i.tags }), 's');
  });
  it('persists rows PENDING with a ~50 minute expiry, ids unique', async () => {
    const m = load();
    const out = await m.createDirectImageUploadIntents('u', 'ads', 3);
    const data = m.prisma.directUploadIntent.createMany.mock.calls[0][0].data;
    expect(new Set(out.map((x: any) => x.publicId)).size).toBe(3);
    expect(data).toHaveLength(3);
    const mins = (data[0].expiresAt.getTime() - Date.now()) / 60000;
    expect(mins).toBeGreaterThan(49); expect(mins).toBeLessThanOrEqual(50);
    expect(data[0]).toMatchObject({ userId: 'u', purpose: 'ads', status: 'PENDING' });
  });
  it('a DB failure on persist propagates and nothing is returned', async () => {
    const m = load(); m.prisma.directUploadIntent.createMany.mockRejectedValue(new Error('db'));
    await expect(m.createDirectImageUploadIntents('u', 'ads', 1)).rejects.toThrow('db');
  });
  it('prunes at most once per hour per process; prune failure is only logged', async () => {
    const m = load();
    m.prisma.directUploadIntent.deleteMany.mockRejectedValue(new Error('prune'));
    await m.createDirectImageUploadIntents('u', 'ads', 1);
    await new Promise(r => setImmediate(r));
    await m.createDirectImageUploadIntents('u', 'ads', 1);
    expect(m.prisma.directUploadIntent.deleteMany).toHaveBeenCalledTimes(1);
    expect(m.logger.warn).toHaveBeenCalledWith(expect.stringContaining('prune'), expect.anything());
    const cutoff = m.prisma.directUploadIntent.deleteMany.mock.calls[0][0].where.expiresAt.lt.getTime();
    expect(Date.now() - cutoff).toBeGreaterThan(7 * 864e5 - 5000);
  });
  it('prunes again after the hour has passed', async () => {
    const m = load(); const real = Date.now; let t = real();
    jest.spyOn(Date, 'now').mockImplementation(() => t);
    await m.createDirectImageUploadIntents('u', 'ads', 1);
    t += 61 * 60 * 1000;
    await m.createDirectImageUploadIntents('u', 'ads', 1);
    expect(m.prisma.directUploadIntent.deleteMany).toHaveBeenCalledTimes(2);
    (Date.now as jest.Mock).mockRestore();
  });
});

describe('consumeDirectImageUploadIntents', () => {
  const tx = (count: number) => ({ directUploadIntent: { updateMany: jest.fn().mockResolvedValue({ count }) } } as any);
  it.each([[[]], [null], ['x'], [Array.from({ length: MAX_IMAGES_PER_ENTITY + 1 }, (_, i) => 'p' + i)]])('invalid batch %# -> DIRECT_UPLOAD_INVALID', async ids => {
    const m = load(); const t = tx(1);
    expect((await rej(m.consumeDirectImageUploadIntents(t, 'u', 'ads', ids))).code).toBe('DIRECT_UPLOAD_INVALID');
    expect(t.directUploadIntent.updateMany).not.toHaveBeenCalled();
  });
  it('requests batch over 5 rejected', async () => {
    const m = load();
    expect((await rej(m.consumeDirectImageUploadIntents(tx(6), 'u', 'requests', ['1', '2', '3', '4', '5', '6']))).code).toBe('DIRECT_UPLOAD_INVALID');
  });
  it('duplicates rejected', async () => {
    const m = load();
    expect((await rej(m.consumeDirectImageUploadIntents(tx(2), 'u', 'ads', ['a', 'a']))).code).toBe('DUPLICATE_IMAGE');
  });
  it('count mismatch (missing/expired/used/other user) throws so the transaction rolls back', async () => {
    const m = load();
    expect((await rej(m.consumeDirectImageUploadIntents(tx(1), 'u', 'ads', ['a', 'b']))).code).toBe('DIRECT_UPLOAD_ALREADY_CONSUMED');
  });
  it('only PENDING, unexpired, same-user same-purpose rows are flipped to CONSUMED', async () => {
    const m = load(); const t = tx(2);
    await m.consumeDirectImageUploadIntents(t, 'u', 'products', ['a', 'b']);
    const arg = t.directUploadIntent.updateMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ publicId: { in: ['a', 'b'] }, userId: 'u', purpose: 'products', status: 'PENDING' });
    expect(arg.where.expiresAt.gt).toBeInstanceOf(Date);
    expect(arg.data).toMatchObject({ status: 'CONSUMED' }); expect(arg.data.consumedAt).toBeInstanceOf(Date);
  });
});

describe('resolveDirectImageUploads', () => {
  const U = 'user-1';
  const tags = (purpose = 'ads', u = U) => ['marketplat_direct_upload', `marketplat_owner_${token(u)}`, `marketplat_purpose_${purpose}`];
  const resource = (id: string, o: any = {}) => ({ public_id: id, resource_type: 'image', tags: tags(), format: 'webp', bytes: 1000, width: 800, height: 600, secure_url: `https://res.cloudinary.com/cn/image/upload/v1/${id}.webp`, ...o });
  const setup = (ids: string[], res: (id: string) => any, issued = ids.length) => {
    const m = load();
    m.prisma.directUploadIntent.findMany.mockResolvedValue(ids.slice(0, issued).map(publicId => ({ publicId })));
    m.cld.api.resource.mockImplementation(async (id: string) => res(id));
    return m;
  };
  it('unconfigured -> 503', async () => {
    mockEnv.cloudinary.isConfigured = false; const m = load();
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', [pid(U, 'ads')]))).statusCode).toBe(503);
  });
  it.each([[[]], [null], [Array.from({ length: MAX_IMAGES_PER_ENTITY + 1 }, (_, i) => 'p' + i)]])('bad batch %# -> INVALID_DIRECT_IMAGES', async ids => {
    const m = load();
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', ids))).code).toBe('INVALID_DIRECT_IMAGES');
  });
  it('requests over 5 -> INVALID_DIRECT_IMAGES', async () => {
    const m = load();
    expect((await rej(m.resolveDirectImageUploads(U, 'requests', ['1', '2', '3', '4', '5', '6']))).code).toBe('INVALID_DIRECT_IMAGES');
  });
  it('duplicates -> DUPLICATE_IMAGE', async () => {
    const m = load();
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', ['a', 'a']))).code).toBe('DUPLICATE_IMAGE');
  });
  it('ids not issued to this user/purpose -> already consumed error, Cloudinary never called', async () => {
    const id = pid(U, 'ads'); const m = setup([id], () => resource(id), 0);
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', [id]))).code).toBe('DIRECT_UPLOAD_ALREADY_CONSUMED');
    expect(m.cld.api.resource).not.toHaveBeenCalled();
    expect(m.prisma.directUploadIntent.findMany.mock.calls[0][0].where).toMatchObject({ userId: U, purpose: 'ads' });
  });
  it('resolves canonical urls for valid assets, in input order', async () => {
    const ids = [pid(U, 'ads', 1), pid(U, 'ads', 2), pid(U, 'ads', 3), pid(U, 'ads', 4)];
    const m = setup(ids, id => resource(id));
    const out = await m.resolveDirectImageUploads(U, 'ads', ids);
    expect(out.map((x: any) => x.publicId)).toEqual(ids);
    expect(out[0].url).toBe(`https://res.cloudinary.com/cn/image/upload/v1/${ids[0]}.webp`);
    expect(m.cld.api.resource).toHaveBeenCalledWith(ids[0], { resource_type: 'image', type: 'upload' });
  });
  it.each([
    ['wrong owner token', pid('someone-else', 'ads')], ['wrong purpose folder', pid(U, 'products')], ['not hex', `classifieds/ads/mp_${token(U)}_${'z'.repeat(32)}`],
    ['too long', pid(U, 'ads') + 'a'.repeat(200)], ['traversal', `classifieds/ads/../mp_${token(U)}_${'a'.repeat(32)}`],
  ])('id shape: %s -> OWNER_MISMATCH', async (_n, id) => {
    const m = setup([id], () => resource(id));
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', [id]))).code).toBe('DIRECT_UPLOAD_OWNER_MISMATCH');
    expect(m.cld.api.resource).not.toHaveBeenCalled();
  });
  it.each([
    ['public_id mismatch', { public_id: 'other' }], ['not an image', { resource_type: 'video' }], ['missing owner tag', { tags: ['marketplat_direct_upload', `marketplat_purpose_ads`] }],
    ['wrong purpose tag', { tags: tags('products') }], ['someone else’s owner tag', { tags: tags('ads', 'other') }], ['tags not array', { tags: 'x' }], ['no tags', { tags: undefined }],
  ])('asset authorization: %s -> INVALID_ASSET', async (_n, o) => {
    const id = pid(U, 'ads'); const m = setup([id], () => resource(id, o));
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', [id]))).code).toBe('DIRECT_UPLOAD_INVALID_ASSET');
  });
  it.each([
    ['gif format', { format: 'gif' }], ['missing format', { format: undefined }], ['zero bytes', { bytes: 0 }], ['NaN bytes', { bytes: 'x' }], ['too many bytes', { bytes: MAX_IMAGE_SIZE_BYTES + 1 }],
    ['zero width', { width: 0 }], ['NaN height', { height: 'x' }], ['too many pixels', { width: 10000, height: 4001 }], ['foreign host', { secure_url: 'https://evil.com/image/upload/a.webp' }],
    ['other cloud', { secure_url: 'https://res.cloudinary.com/other/image/upload/a.webp' }], ['no url', { secure_url: undefined }],
  ])('media validation: %s -> INVALID_DIRECT_IMAGE', async (_n, o) => {
    const id = pid(U, 'ads'); const m = setup([id], () => resource(id, o));
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', [id]))).code).toBe('INVALID_DIRECT_IMAGE');
  });
  it.each(['jpg', 'JPEG', 'png', 'webp'])('accepts format %s and exact limits', async format => {
    const id = pid(U, 'ads'); const m = setup([id], () => resource(id, { format, bytes: MAX_IMAGE_SIZE_BYTES, width: 10000, height: 4000 }));
    await expect(m.resolveDirectImageUploads(U, 'ads', [id])).resolves.toHaveLength(1);
  });
  it('unknown Cloudinary failures become a retryable 503 without leaking details', async () => {
    const id = pid(U, 'ads'); const m = setup([id], () => { throw new Error('secret api detail'); });
    const e = await rej(m.resolveDirectImageUploads(U, 'ads', [id]));
    expect(e.statusCode).toBe(503); expect(e.message).not.toContain('secret');
  });
  it('typed errors from a worker pass through; one bad asset fails the batch', async () => {
    const ids = [pid(U, 'ads', 1), pid(U, 'ads', 2)];
    const m = setup(ids, id => (id === ids[1] ? resource(id, { format: 'gif' }) : resource(id)));
    expect((await rej(m.resolveDirectImageUploads(U, 'ads', ids))).code).toBe('INVALID_DIRECT_IMAGE');
  });
  it('processes at most 3 assets concurrently', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => pid(U, 'ads', i)); let cur = 0; let peak = 0;
    const m = setup(ids, id => resource(id));
    m.cld.api.resource.mockImplementation(async (id: string) => { cur++; peak = Math.max(peak, cur); await new Promise(r => setTimeout(r, 5)); cur--; return resource(id); });
    await m.resolveDirectImageUploads(U, 'ads', ids.slice(0, Math.min(ids.length, MAX_IMAGES_PER_ENTITY)));
    expect(peak).toBeLessThanOrEqual(3);
    if (MAX_IMAGES_PER_ENTITY >= 3) expect(peak).toBe(3);
  });
});
