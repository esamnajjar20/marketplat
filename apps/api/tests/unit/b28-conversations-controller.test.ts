/** Coverage batch 28: conversations.controller getMedia, unpin/unstar, reaction removal, delete. */
jest.mock('../../src/modules/engagement/conversations/conversations.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/engagement/conversations/conversations.service', () => ({
  conversationsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/shared/errors/errorResponse', () => ({ sendApiError: jest.fn() }));
jest.mock('../../src/config/cloudinary', () => ({ uploadImage: jest.fn(), uploadAudio: jest.fn(), uploadRawFile: jest.fn() }));
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({ deleteCloudinaryAsset: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/shared/media/cloudinaryMediaUrl', () => ({ parseTrustedCloudinaryMediaUrl: jest.fn() }));

import { conversationsController as c } from '../../src/modules/engagement/conversations/conversations.controller';
import { conversationsService as svc } from '../../src/modules/engagement/conversations/conversations.service';
import { sendApiError } from '../../src/shared/errors/errorResponse';
import { mkRes } from './_ctrl-helper';
import { uploadImage, uploadAudio, uploadRawFile } from '../../src/config/cloudinary';
import { deleteCloudinaryAsset } from '../../src/shared/media/cloudinaryHelpers';
import { parseTrustedCloudinaryMediaUrl } from '../../src/shared/media/cloudinaryMediaUrl';
import { EventEmitter } from 'events';

const S = svc as any;
const user = { userId: 'u1' };
const run = async (h: any, req: any) => { const res = mkRes(); const next = jest.fn(); await h(req, res, next); return { res, next }; };
beforeEach(() => jest.clearAllMocks());

describe.each([
  ['getMedia', 'getMedia', { user, params: { id: 'c1' }, query: { limit: 7 } }, ['u1', 'c1', 7], 'Conversation media fetched'],
  ['unpinMessage', 'setMessagePin', { user, params: { id: 'c1', messageId: 'm1' } }, ['u1', 'c1', 'm1', false], 'Message unpinned'],
  ['unstarMessage', 'setMessageStar', { user, params: { id: 'c1', messageId: 'm1' } }, ['u1', 'c1', 'm1', false], 'Message unstarred'],
  ['pinMessage', 'setMessagePin', { user, params: { id: 'c1', messageId: 'm1' } }, ['u1', 'c1', 'm1', true], 'Message pinned'],
  ['starMessage', 'setMessageStar', { user, params: { id: 'c1', messageId: 'm1' } }, ['u1', 'c1', 'm1', true], 'Message starred'],
  ['setMessageReaction', 'setMessageReaction', { user, params: { id: 'c1', messageId: 'm1' }, body: { emoji: '👍' } }, ['u1', 'c1', 'm1', '👍', true], 'Reaction added'],
  ['deleteMessage', 'deleteMessage', { user, params: { id: 'c1', messageId: 'm1' } }, ['u1', 'c1', 'm1'], 'Message deleted'],
  ['getUnreadCount', 'getUnreadCount', { user }, ['u1'], 'Unread conversation count'],
  ['getConversationById', 'getConversationById', { user, params: { id: 'c1' } }, ['u1', 'c1'], 'Conversation fetched'],
  ['deleteConversation', 'deleteConversationForUser', { user, params: { id: 'c1' } }, ['u1', 'c1'], 'Conversation deleted'],
] as Array<[string, string, any, any[], string]>)('%s', (h, fn, req, args, message) => {
  it('success', async () => {
    S[fn].mockResolvedValue({ ok: 1 });
    const { res, next } = await run((c as any)[h], req);
    expect(S[fn]).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message });
    expect(next).not.toHaveBeenCalled();
  });
  it('forwards service error', async () => {
    const e = new Error('x'); S[fn].mockRejectedValue(e);
    expect((await run((c as any)[h], req)).next).toHaveBeenCalledWith(e);
  });
  it('unauthenticated', async () => {
    const { user: _u, ...anon } = req;
    const { next } = await run((c as any)[h], anon);
    expect(next).toHaveBeenCalledTimes(1); expect(S[fn]).not.toHaveBeenCalled();
  });
});

describe('removeMessageReaction', () => {
  const req = (emoji: any) => ({ user, params: { id: 'c1', messageId: 'm1', emoji } });
  it.each(['👍', '❤️', '😂', '😮', '😢', '🙏'])('removes %s', async e => {
    S.setMessageReaction.mockResolvedValue({ r: 1 });
    const { res } = await run(c.removeMessageReaction, req(e));
    expect(S.setMessageReaction).toHaveBeenCalledWith('u1', 'c1', 'm1', e, false);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Reaction removed', data: { r: 1 } });
  });
  it.each(['🔥', '', undefined, 'x'])('rejects %j with 400', async e => {
    const { res } = await run(c.removeMessageReaction, req(e));
    expect(sendApiError).toHaveBeenCalledWith(expect.anything(), res, 400, expect.anything(), 'Invalid reaction');
    expect(S.setMessageReaction).not.toHaveBeenCalled();
  });
  it('error / unauthenticated', async () => {
    const e = new Error('x'); S.setMessageReaction.mockRejectedValue(e);
    expect((await run(c.removeMessageReaction, req('👍'))).next).toHaveBeenCalledWith(e);
    expect((await run(c.removeMessageReaction, { params: req('👍').params })).next).toHaveBeenCalledTimes(1);
  });
});

describe('start / list / messages / send', () => {
  it('startConversation picks adId, serviceRequestId, or user', async () => {
    S.startFromAd.mockResolvedValue({ k: 'ad' }); S.startFromServiceRequest.mockResolvedValue({ k: 'sr' }); S.startFromUser.mockResolvedValue({ k: 'u' });
    let r = await run(c.startConversation, { user, body: { adId: 'a1' } });
    expect(S.startFromAd).toHaveBeenCalledWith('u1', 'a1'); expect(r.res.status).toHaveBeenCalledWith(201);
    await run(c.startConversation, { user, body: { serviceRequestId: 's1' } });
    expect(S.startFromServiceRequest).toHaveBeenCalledWith('u1', 's1');
    await run(c.startConversation, { user, body: { userId: 'x', context: 'ctx' } });
    expect(S.startFromUser).toHaveBeenCalledWith('u1', 'x', 'ctx');
    S.startFromAd.mockRejectedValue(new Error('e'));
    expect((await run(c.startConversation, { user, body: { adId: 'a1' } })).next).toHaveBeenCalled();
    expect((await run(c.startConversation, { body: {} })).next).toHaveBeenCalled();
  });
  it('getMyConversations / getMessages paginate', async () => {
    S.getMyConversations.mockResolvedValue({ items: [1], meta: { total: 1 } }); S.getMessages.mockResolvedValue({ items: [2], meta: { total: 2 } });
    let r = await run(c.getMyConversations, { user, query: { page: 1 } });
    expect(r.res.json.mock.calls[0][0]).toMatchObject({ data: [1], meta: { pagination: { total: 1 } } });
    r = await run(c.getMessages, { user, params: { id: 'c1' }, query: { limit: 5 } });
    expect(S.getMessages).toHaveBeenCalledWith('u1', 'c1', { limit: 5 });
    expect(r.res.json.mock.calls[0][0]).toMatchObject({ message: 'Messages fetched', data: [2] });
    S.getMyConversations.mockRejectedValue(new Error('x')); S.getMessages.mockRejectedValue(new Error('x'));
    expect((await run(c.getMyConversations, { user, query: {} })).next).toHaveBeenCalled();
    expect((await run(c.getMessages, { user, params: {}, query: {} })).next).toHaveBeenCalled();
  });
  it('sendMessage passes offline op id and optional reply id', async () => {
    S.sendMessage.mockResolvedValue({ id: 'm' });
    await run(c.sendMessage, { user, params: { id: 'c1' }, body: { body: 'hi', imageUrl: 'u', replyToMessageId: 'r' }, headers: { 'x-offline-op-id': 'op1' } });
    expect(S.sendMessage).toHaveBeenLastCalledWith('u1', 'c1', { body: 'hi', imageUrl: 'u', replyToMessageId: 'r' }, 'op1');
    await run(c.sendMessage, { user, params: { id: 'c1' }, body: { body: 'hi' }, headers: {} });
    expect(S.sendMessage).toHaveBeenLastCalledWith('u1', 'c1', { body: 'hi', imageUrl: undefined }, null);
    S.sendMessage.mockRejectedValue(new Error('x'));
    expect((await run(c.sendMessage, { user, params: {}, body: {}, headers: {} })).next).toHaveBeenCalled();
  });
  it('setFlags converts mutedUntil: undefined / date string / falsy -> null', async () => {
    S.setConversationFlags.mockResolvedValue({});
    await run(c.setFlags, { user, params: { id: 'c1' }, body: { archived: true } });
    expect(S.setConversationFlags.mock.calls[0][2]).toEqual({ archived: true, mutedUntil: undefined });
    await run(c.setFlags, { user, params: { id: 'c1' }, body: { mutedUntil: '2030-01-01T00:00:00Z' } });
    expect(S.setConversationFlags.mock.calls[1][2].mutedUntil).toEqual(new Date('2030-01-01T00:00:00Z'));
    await run(c.setFlags, { user, params: { id: 'c1' }, body: { mutedUntil: null } });
    expect(S.setConversationFlags.mock.calls[2][2].mutedUntil).toBeNull();
    S.setConversationFlags.mockRejectedValue(new Error('x'));
    expect((await run(c.setFlags, { user, params: {}, body: {} })).next).toHaveBeenCalled();
  });
});

describe('upload message endpoints', () => {
  const file = { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf', size: 1 };
  const cases: Array<[string, jest.Mock, any, string, 'image' | 'raw' | 'video', string, string]> = [
    ['sendMessageImage', uploadImage as jest.Mock, { url: 'U', publicId: 'P' }, 'imageUrl', 'image', 'Message sent', 'IMAGE_REQUIRED'],
    ['sendMessageFile', uploadRawFile as jest.Mock, { url: 'U', publicId: 'P' }, 'fileUrl', 'raw', 'File message sent', 'NO_FILE_ATTACHED'],
    ['sendMessageAudio', uploadAudio as jest.Mock, { url: 'U', publicId: 'P' }, 'audioUrl', 'video', 'Voice message sent', 'NO_FILE_ATTACHED'],
  ];
  describe.each(cases)('%s', (h, uploader, uploaded, urlField, kind, message) => {
    const req = (o: any = {}) => ({ user, params: { id: 'c1' }, file, body: { body: 'cap', replyToMessageId: 'r1' }, headers: { 'x-offline-op-id': 'op' }, ...o });
    beforeEach(() => { uploader.mockResolvedValue(uploaded); (deleteCloudinaryAsset as jest.Mock).mockClear(); });
    it('no file -> 400 and nothing uploaded', async () => {
      await run((c as any)[h], req({ file: undefined }));
      expect(sendApiError).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, expect.anything(), expect.any(String));
      expect(uploader).not.toHaveBeenCalled();
    });
    it('success keeps the new asset', async () => {
      S.sendMessage.mockResolvedValue({ [urlField]: 'U' });
      const { res } = await run((c as any)[h], req());
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json.mock.calls[0][0]).toMatchObject({ message });
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
      expect(S.sendMessage.mock.calls[0][2]).toMatchObject({ body: 'cap', replyToMessageId: 'r1' });
      expect(S.sendMessage.mock.calls[0][3]).toBe('op');
    });
    it('idempotency hit (older message returned) deletes the fresh upload', async () => {
      S.sendMessage.mockResolvedValue({ [urlField]: 'OLD' });
      await run((c as any)[h], req());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', kind);
    });
    it('send failure cleans up the upload and forwards the error', async () => {
      const e = new Error('x'); S.sendMessage.mockRejectedValue(e);
      const { next } = await run((c as any)[h], req());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', kind);
      expect(next).toHaveBeenCalledWith(e);
    });
    it('non-string body/reply fields are dropped; missing offline id -> null', async () => {
      S.sendMessage.mockResolvedValue({ [urlField]: 'U' });
      await run((c as any)[h], req({ body: { body: 5, replyToMessageId: 7 }, headers: {} }));
      expect(S.sendMessage.mock.calls[0][2]).toMatchObject({ body: undefined, replyToMessageId: undefined });
      expect(S.sendMessage.mock.calls[0][3]).toBeNull();
    });
    it('upload failure forwarded', async () => {
      const e = new Error('up'); uploader.mockRejectedValue(e);
      expect((await run((c as any)[h], req())).next).toHaveBeenCalledWith(e);
    });
    it('unauthenticated', async () => {
      expect((await run((c as any)[h], req({ user: undefined }))).next).toHaveBeenCalledTimes(1);
    });
  });
  it('audio without publicId never calls delete', async () => {
    (uploadAudio as jest.Mock).mockResolvedValue({ url: 'U' });
    S.sendMessage.mockResolvedValue({ audioUrl: 'OLD' });
    await run(c.sendMessageAudio, { user, params: { id: 'c1' }, file, body: {}, headers: {} });
    S.sendMessage.mockRejectedValue(new Error('x'));
    await run(c.sendMessageAudio, { user, params: { id: 'c1' }, file, body: {}, headers: {} });
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
});

describe('getMediaAsset', () => {
  const asset = (o: any = {}) => ({ url: 'https://res.cloudinary.com/x/a', fileSize: 10, mimeType: 'image/png', fileName: 'p.png', ...o });
  const mkR = () => { const r: any = new EventEmitter(); Object.assign(r, { headersSent: false, writableEnded: false, destroyed: false, status: jest.fn(() => r), json: jest.fn(() => r), setHeader: jest.fn(), write: jest.fn(() => true), end: jest.fn(() => { r.writableEnded = true; }), destroy: jest.fn(() => { r.destroyed = true; }) }); return r; };
  const stream = (chunks: Array<Uint8Array | null | Error>) => { let i = 0; return { getReader: () => ({ read: jest.fn(async () => { if (i >= chunks.length) return { done: true }; const c = chunks[i++]; if (c instanceof Error) throw c; return { done: false, value: c }; }), cancel: jest.fn().mockResolvedValue(undefined), releaseLock: jest.fn() }), cancel: jest.fn().mockResolvedValue(undefined) }; };
  const remote = (o: any = {}) => ({ ok: true, body: stream([new Uint8Array([1, 2, 3])]), ...o, headers: new Headers(o.headers ?? {}) });
  const go = async (params: any, res = mkR()) => { const next = jest.fn(); await c.getMediaAsset({ user, params } as any, res, next); return { res, next }; };
  const P = { id: 'c1', messageId: 'm1', kind: 'image' };
  beforeEach(() => {
    S.getMediaAsset.mockResolvedValue(asset());
    (parseTrustedCloudinaryMediaUrl as jest.Mock).mockImplementation((u: string) => new URL(u));
    (global as any).fetch = jest.fn().mockResolvedValue(remote());
  });
  const sent = (code: number) => expect(sendApiError).toHaveBeenCalledWith(expect.anything(), expect.anything(), code, expect.anything(), expect.any(String));

  it.each([[{ id: '', messageId: 'm', kind: 'image' }], [{ id: 'c', messageId: '', kind: 'image' }], [{ id: 'c', messageId: 'm', kind: 'video' }], [{ id: 'c', messageId: 'm' }]])('invalid params %j -> 400', async p => {
    await go(p); sent(400); expect(S.getMediaAsset).not.toHaveBeenCalled();
  });
  it('untrusted provider -> 404', async () => { (parseTrustedCloudinaryMediaUrl as jest.Mock).mockReturnValue(null); await go(P); sent(404); expect(fetch).not.toHaveBeenCalled(); });
  it('stored size over limit -> 413 without fetching', async () => { S.getMediaAsset.mockResolvedValue(asset({ fileSize: 16 * 1024 * 1024 })); await go(P); sent(413); expect(fetch).not.toHaveBeenCalled(); });
  it('null stored size is allowed', async () => { S.getMediaAsset.mockResolvedValue(asset({ fileSize: null })); const { res } = await go(P); expect(res.end).toHaveBeenCalled(); });
  it('fetch failure -> 503', async () => { (fetch as jest.Mock).mockRejectedValue(new Error('net')); await go(P); sent(503); });
  it('remote not ok -> 503 and body cancelled', async () => { const r = remote({ ok: false }); (fetch as jest.Mock).mockResolvedValue(r); await go(P); sent(503); expect(r.body.cancel).toHaveBeenCalled(); });
  it('remote without body -> 503', async () => { (fetch as jest.Mock).mockResolvedValue(remote({ body: null })); await go(P); sent(503); });
  it('declared content-length over limit -> 413', async () => { const r = remote({ headers: { 'content-length': String(20 * 1024 * 1024) } }); (fetch as jest.Mock).mockResolvedValue(r); await go(P); sent(413); expect(r.body.cancel).toHaveBeenCalled(); });
  it('non-numeric content-length is ignored', async () => { (fetch as jest.Mock).mockResolvedValue(remote({ headers: { 'content-length': 'abc' } })); const { res } = await go(P); expect(res.end).toHaveBeenCalled(); });
  it('streams an image inline with safe headers', async () => {
    const { res } = await go(P);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', 'inline');
    expect(res.write).toHaveBeenCalledTimes(1); expect(res.end).toHaveBeenCalled();
  });
  it('files are attachments with an RFC5987-encoded sanitized name', async () => {
    S.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: 'a/b"c(1)\d.pdf' }));
    const { res } = await go({ ...P, kind: 'file' });
    const cd = res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1];
    expect(cd).toMatch(/^attachment; filename="download"; filename\*=UTF-8''/);
    expect(cd).not.toMatch(/[\/"]c|\u0001/);
    expect(cd).toContain('%28'); expect(cd).toContain('%29');
  });
  it('missing file name falls back to message id; long names truncated to 180', async () => {
    S.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: '' }));
    let { res } = await go({ ...P, kind: 'file' });
    expect(res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1]).toContain('message-m1');
    S.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: 'a'.repeat(400) }));
    ({ res } = await go({ ...P, kind: 'file' }));
    expect(res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1].split("UTF-8''")[1]).toHaveLength(180);
  });
  it.each([
    ['image', 'text/html', 'image/webp', 'image/webp'], ['image', 'text/html', 'text/html', 'image/jpeg'], ['image', 'IMAGE/PNG; charset=x', null, 'image/png'],
    ['audio', 'x/y', 'audio/ogg', 'audio/ogg'], ['audio', 'x/y', null, 'audio/mpeg'], ['audio', 'audio/wav', null, 'audio/wav'],
    ['file', 'x/y', 'application/zip', 'application/zip'], ['file', 'x/y', 'text/html', 'application/octet-stream'], ['file', 'text/csv', null, 'text/csv'],
  ])('content type %s stored=%s remote=%s -> %s', async (kind, stored, remoteType, expected) => {
    S.getMediaAsset.mockResolvedValue(asset({ mimeType: stored }));
    (fetch as jest.Mock).mockResolvedValue(remote({ headers: remoteType ? { 'content-type': remoteType } : {} }));
    const { res } = await go({ ...P, kind });
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', expected);
  });
  it('skips empty chunks', async () => {
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([null, new Uint8Array([1])]) }));
    const { res } = await go(P); expect(res.write).toHaveBeenCalledTimes(1);
  });
  it('stream exceeding the cap after headers destroys the response', async () => {
    const big = new Uint8Array(9 * 1024 * 1024);
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([big, big]) }));
    const res = mkR(); res.headersSent = true;
    await go(P, res); expect(res.destroy).toHaveBeenCalled(); expect(res.end).not.toHaveBeenCalled();
  });
  it('stream exceeding the cap before headers sent -> 413', async () => {
    const big = new Uint8Array(16 * 1024 * 1024);
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([big]) }));
    await go(P); sent(413);
  });
  it('stream error before headers -> 503; after headers -> destroy; already destroyed -> nothing', async () => {
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([new Error('boom')]) }));
    await go(P); sent(503);
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([new Error('boom')]) }));
    let res = mkR(); res.headersSent = true; await go(P, res); expect(res.destroy).toHaveBeenCalled();
    (fetch as jest.Mock).mockResolvedValue(remote({ body: stream([new Error('boom')]) }));
    res = mkR(); res.headersSent = true; res.destroyed = true; await go(P, res); expect(res.destroy).not.toHaveBeenCalled();
  });
  it('waits for drain on backpressure', async () => {
    const res = mkR(); res.write = jest.fn(() => false);
    const p = go(P, res);
    await new Promise(r => setImmediate(r));
    res.emit('drain');
    await p; expect(res.end).toHaveBeenCalled();
  });
  it('backpressure then client close rejects -> destroy path', async () => {
    const res = mkR(); res.headersSent = true; res.write = jest.fn(() => false);
    const p = go(P, res);
    await new Promise(r => setImmediate(r));
    res.emit('close');
    await p; expect(res.destroy).toHaveBeenCalled();
  });
  it('backpressure then error rejects', async () => {
    const res = mkR(); res.headersSent = true; res.write = jest.fn(() => false);
    const p = go(P, res);
    await new Promise(r => setImmediate(r));
    res.emit('error', new Error('sock'));
    await p; expect(res.destroy).toHaveBeenCalled();
  });
  it('client closing mid-stream aborts the upstream request unless already finished', async () => {
    let signal: AbortSignal | undefined;
    (fetch as jest.Mock).mockImplementation(async (_u: string, o: any) => { signal = o.signal; return remote(); });
    const res = mkR(); res.write = jest.fn(() => { res.emit('close'); return true; });
    await go(P, res);
    expect(signal!.aborted).toBe(true);
    const res2 = mkR(); res2.writableEnded = true; res2.write = jest.fn(() => { res2.emit('close'); return true; });
    await go(P, res2);
    expect(signal!.aborted).toBe(false);
  });
  it('service error and auth failure forwarded', async () => {
    const e = new Error('nf'); S.getMediaAsset.mockRejectedValue(e);
    expect((await go(P)).next).toHaveBeenCalledWith(e);
    const next = jest.fn(); await c.getMediaAsset({ params: P } as any, mkR(), next); expect(next).toHaveBeenCalledTimes(1);
  });
});
