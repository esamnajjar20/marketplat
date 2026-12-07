import { EventEmitter } from 'events';

jest.mock('../../src/modules/engagement/conversations/conversations.service');
jest.mock('../../src/shared/auth/requireUser');
jest.mock('../../src/config/cloudinary', () => ({ uploadAudio: jest.fn(), uploadImage: jest.fn(), uploadRawFile: jest.fn() }));
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({ deleteCloudinaryAsset: jest.fn() }));
jest.mock('../../src/shared/media/cloudinaryMediaUrl', () => ({ parseTrustedCloudinaryMediaUrl: jest.fn() }));
jest.mock('../../src/shared/errors/errorResponse', () => ({ sendApiError: jest.fn() }));

import { conversationsController as c } from '../../src/modules/engagement/conversations/conversations.controller';
import { conversationsService } from '../../src/modules/engagement/conversations/conversations.service';
import { requireUser } from '../../src/shared/auth/requireUser';
import { uploadAudio, uploadImage, uploadRawFile } from '../../src/config/cloudinary';
import { deleteCloudinaryAsset } from '../../src/shared/media/cloudinaryHelpers';
import { parseTrustedCloudinaryMediaUrl } from '../../src/shared/media/cloudinaryMediaUrl';
import { sendApiError } from '../../src/shared/errors/errorResponse';
import { mockRequest, mockResponse, mockNext } from '../helpers/httpMocks.helper';

const svc: any = conversationsService;
const apiErr = sendApiError as jest.Mock;
const next = () => mockNext() as unknown as jest.Mock;

beforeEach(() => {
  jest.resetAllMocks();
  (requireUser as jest.Mock).mockReturnValue({ userId: 'u1' });
});

describe('startConversation routing', () => {
  it('adId -> startFromAd', async () => {
    svc.startFromAd.mockResolvedValue({ id: 'c' });
    const res: any = mockResponse();
    await c.startConversation(mockRequest({ body: { adId: 'a1' } }), res, next());
    expect(svc.startFromAd).toHaveBeenCalledWith('u1', 'a1');
    expect(res.status).toHaveBeenCalledWith(201);
  });
  it('serviceRequestId -> startFromServiceRequest', async () => {
    svc.startFromServiceRequest.mockResolvedValue({ id: 'c' });
    await c.startConversation(mockRequest({ body: { serviceRequestId: 'r1' } }), mockResponse(), next());
    expect(svc.startFromServiceRequest).toHaveBeenCalledWith('u1', 'r1');
    expect(svc.startFromAd).not.toHaveBeenCalled();
  });
  it('userId (+context) -> startFromUser', async () => {
    svc.startFromUser.mockResolvedValue({ id: 'c' });
    const context = { type: 'product', id: 'p1' };
    await c.startConversation(mockRequest({ body: { userId: 'u2', context } }), mockResponse(), next());
    expect(svc.startFromUser).toHaveBeenCalledWith('u1', 'u2', context);
  });
  it.each([[{}], [{ adId: 'a', userId: 'u' }], [{ adId: '' }], [{ userId: 'u', context: { type: 'x', id: '1' } }]])('rejects body %p', async body => {
    const n = next();
    await c.startConversation(mockRequest({ body }), mockResponse(), n);
    expect(n).toHaveBeenCalledWith(expect.anything());
    expect(svc.startFromAd).not.toHaveBeenCalled();
    expect(svc.startFromUser).not.toHaveBeenCalled();
  });
});

describe('list / read endpoints', () => {
  it('getMyConversations passes parsed query and pagination meta', async () => {
    svc.getMyConversations.mockResolvedValue({ items: [1], meta: { page: 1 } });
    const res: any = mockResponse();
    await c.getMyConversations(mockRequest({ query: { page: '2', limit: '10', q: 'abc', unreadOnly: 'true', source: 'stores', role: 'buying' } as any }), res, next());
    const q = svc.getMyConversations.mock.calls[0][1];
    expect(q).toMatchObject({ page: 2, limit: 10, q: 'abc', source: 'stores', role: 'buying' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [1], meta: { pagination: { page: 1 } } });
  });
  it.each([[{ q: 'ab' }], [{ source: 'x' }], [{ role: 'admin' }], [{ limit: '1000' }], [{ page: '0' }]])('getMyConversations rejects %p', async query => {
    const n = next();
    await c.getMyConversations(mockRequest({ query: query as any }), mockResponse(), n);
    expect(n).toHaveBeenCalledWith(expect.anything());
    expect(svc.getMyConversations).not.toHaveBeenCalled();
  });
  it('getUnreadCount', async () => {
    svc.getUnreadCount.mockResolvedValue({ count: 3 });
    const res: any = mockResponse();
    await c.getUnreadCount(mockRequest(), res, next());
    expect(res.json.mock.calls[0][0].data).toEqual({ count: 3 });
  });
  it('getConversationById', async () => {
    svc.getConversationById.mockResolvedValue({ id: 'c1' });
    const res: any = mockResponse();
    await c.getConversationById(mockRequest({ params: { id: 'c1' } }), res, next());
    expect(svc.getConversationById).toHaveBeenCalledWith('u1', 'c1');
  });
  it('getConversationById with empty id -> next(error)', async () => {
    const n = next();
    await c.getConversationById(mockRequest({ params: { id: '' } }), mockResponse(), n);
    expect(n).toHaveBeenCalled();
  });
  it('getMessages', async () => {
    svc.getMessages.mockResolvedValue({ items: ['m'], meta: { next: 'x' } });
    const res: any = mockResponse();
    await c.getMessages(mockRequest({ params: { id: 'c1' }, query: { limit: '20', before: 'cur' } as any }), res, next());
    expect(svc.getMessages).toHaveBeenCalledWith('u1', 'c1', expect.objectContaining({ limit: 20, before: 'cur' }));
    expect(res.json.mock.calls[0][0].data).toEqual(['m']);
  });
  it('getMessages rejects over-long cursor', async () => {
    const n = next();
    await c.getMessages(mockRequest({ params: { id: 'c1' }, query: { before: 'x'.repeat(301) } as any }), mockResponse(), n);
    expect(n).toHaveBeenCalled();
    expect(svc.getMessages).not.toHaveBeenCalled();
  });
  it('getMedia passes limit', async () => {
    svc.getMedia.mockResolvedValue([{ id: 'm' }]);
    await c.getMedia(mockRequest({ params: { id: 'c1' }, query: { limit: '5' } as any }), mockResponse(), next());
    expect(svc.getMedia).toHaveBeenCalledWith('u1', 'c1', 5);
  });
  it('read endpoints propagate service errors', async () => {
    const e = new Error('boom');
    svc.getUnreadCount.mockRejectedValue(e);
    const n = next();
    await c.getUnreadCount(mockRequest(), mockResponse(), n);
    expect(n).toHaveBeenCalledWith(e);
  });
});

describe('sendMessage', () => {
  beforeEach(() => svc.sendMessage.mockResolvedValue({ id: 'm' }));
  it('passes body, image, reply id and the offline op id header', async () => {
    const res: any = mockResponse();
    await c.sendMessage(mockRequest({ params: { id: 'c1' }, body: { body: 'hi', imageUrl: 'https://x.test/a.png', replyToMessageId: 'r1' }, headers: { 'x-offline-op-id': 'op1' } }), res, next());
    expect(svc.sendMessage).toHaveBeenCalledWith('u1', 'c1', { body: 'hi', imageUrl: 'https://x.test/a.png', replyToMessageId: 'r1' }, 'op1');
    expect(res.status).toHaveBeenCalledWith(201);
  });
  it('omits replyToMessageId when absent and uses null op id', async () => {
    await c.sendMessage(mockRequest({ params: { id: 'c1' }, body: { body: 'hi' } }), mockResponse(), next());
    const [, , payload, op] = svc.sendMessage.mock.calls[0];
    expect('replyToMessageId' in payload).toBe(false);
    expect(op).toBeNull();
  });
  it.each([[{}], [{ body: '   ' }], [{ body: 'x'.repeat(2001) }], [{ imageUrl: 'not-a-url' }]])('rejects %p', async body => {
    const n = next();
    await c.sendMessage(mockRequest({ params: { id: 'c1' }, body }), mockResponse(), n);
    expect(n).toHaveBeenCalled();
    expect(svc.sendMessage).not.toHaveBeenCalled();
  });
  it('attachment-only is accepted', async () => {
    await c.sendMessage(mockRequest({ params: { id: 'c1' }, body: { audioUrl: 'https://x.test/a.mp3' } }), mockResponse(), next());
    expect(svc.sendMessage).toHaveBeenCalled();
  });
});

describe('pin/star/reaction/delete/flags', () => {
  const p = { id: 'c1', messageId: 'm1' };
  it.each([
    ['pinMessage', 'setMessagePin', true, 'Message pinned'],
    ['unpinMessage', 'setMessagePin', false, 'Message unpinned'],
    ['starMessage', 'setMessageStar', true, 'Message starred'],
    ['unstarMessage', 'setMessageStar', false, 'Message unstarred'],
  ])('%s', async (fn, svcFn, flag, msg) => {
    svc[svcFn].mockResolvedValue(undefined);
    const res: any = mockResponse();
    await (c as any)[fn](mockRequest({ params: p }), res, next());
    expect(svc[svcFn]).toHaveBeenCalledWith('u1', 'c1', 'm1', flag);
    expect(res.json.mock.calls[0][0].message).toBe(msg);
  });
  it.each(['pinMessage', 'starMessage'])('%s with missing messageId -> next(error)', async fn => {
    const n = next();
    await (c as any)[fn](mockRequest({ params: { id: 'c1' } }), mockResponse(), n);
    expect(n).toHaveBeenCalled();
  });
  it('setMessageReaction adds', async () => {
    svc.setMessageReaction.mockResolvedValue({ r: 1 });
    const res: any = mockResponse();
    await c.setMessageReaction(mockRequest({ params: p, body: { emoji: '👍' } }), res, next());
    expect(svc.setMessageReaction).toHaveBeenCalledWith('u1', 'c1', 'm1', '👍', true);
    expect(res.json.mock.calls[0][0].message).toBe('Reaction added');
  });
  it('setMessageReaction rejects an emoji outside the allow-list', async () => {
    const n = next();
    await c.setMessageReaction(mockRequest({ params: p, body: { emoji: '💩' } }), mockResponse(), n);
    expect(n).toHaveBeenCalled();
    expect(svc.setMessageReaction).not.toHaveBeenCalled();
  });
  it.each(['👍', '❤️', '😂', '😮', '😢', '🙏'])('removeMessageReaction accepts %s', async emoji => {
    svc.setMessageReaction.mockResolvedValue({});
    const res: any = mockResponse();
    await c.removeMessageReaction(mockRequest({ params: { ...p, emoji } as any }), res, next());
    expect(svc.setMessageReaction).toHaveBeenCalledWith('u1', 'c1', 'm1', emoji, false);
    expect(res.json.mock.calls[0][0].message).toBe('Reaction removed');
  });
  it.each([['x'], [''], ['👎']])('removeMessageReaction rejects %p with 400', async emoji => {
    await c.removeMessageReaction(mockRequest({ params: { ...p, emoji } as any }), mockResponse(), next());
    expect(apiErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, expect.anything(), 'Invalid reaction');
    expect(svc.setMessageReaction).not.toHaveBeenCalled();
  });
  it('deleteMessage', async () => {
    svc.deleteMessage.mockResolvedValue({ id: 'm1', deleted: true });
    const res: any = mockResponse();
    await c.deleteMessage(mockRequest({ params: p }), res, next());
    expect(svc.deleteMessage).toHaveBeenCalledWith('u1', 'c1', 'm1');
    expect(res.json.mock.calls[0][0].data).toEqual({ id: 'm1', deleted: true });
  });
  it('deleteConversation', async () => {
    svc.deleteConversationForUser.mockResolvedValue(undefined);
    const res: any = mockResponse();
    await c.deleteConversation(mockRequest({ params: { id: 'c1' } }), res, next());
    expect(svc.deleteConversationForUser).toHaveBeenCalledWith('u1', 'c1');
    expect(res.json.mock.calls[0][0].message).toBe('Conversation deleted');
  });
  describe('setFlags', () => {
    beforeEach(() => svc.setConversationFlags.mockResolvedValue({ id: 'c1' }));
    it('converts mutedUntil string to Date', async () => {
      await c.setFlags(mockRequest({ params: { id: 'c1' }, body: { mutedUntil: '2030-01-01T00:00:00.000Z' } }), mockResponse(), next());
      expect(svc.setConversationFlags.mock.calls[0][2].mutedUntil).toEqual(new Date('2030-01-01T00:00:00.000Z'));
    });
    it('null mutedUntil unmutes', async () => {
      await c.setFlags(mockRequest({ params: { id: 'c1' }, body: { mutedUntil: null } }), mockResponse(), next());
      expect(svc.setConversationFlags.mock.calls[0][2].mutedUntil).toBeNull();
    });
    it('leaves mutedUntil undefined when not provided', async () => {
      await c.setFlags(mockRequest({ params: { id: 'c1' }, body: { pinned: true } }), mockResponse(), next());
      const f = svc.setConversationFlags.mock.calls[0][2];
      expect(f.pinned).toBe(true);
      expect(f.mutedUntil).toBeUndefined();
    });
    it.each([[{}], [{ mutedUntil: 'tomorrow' }], [{ pinned: 'yes' }]])('rejects %p', async body => {
      const n = next();
      await c.setFlags(mockRequest({ params: { id: 'c1' }, body }), mockResponse(), n);
      expect(n).toHaveBeenCalled();
      expect(svc.setConversationFlags).not.toHaveBeenCalled();
    });
  });
});

describe('upload endpoints', () => {
  const file = { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf', size: 1 };
  const mk = (over: any = {}) => mockRequest({ params: { id: 'c1' }, file, body: {}, headers: {}, ...over } as any);

  describe('sendMessageImage', () => {
    beforeEach(() => (uploadImage as jest.Mock).mockResolvedValue({ url: 'U', publicId: 'P' }));
    it('400 IMAGE_REQUIRED without file', async () => {
      await c.sendMessageImage(mk({ file: undefined }), mockResponse(), next());
      expect(apiErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, 'IMAGE_REQUIRED', 'Image required');
      expect(uploadImage).not.toHaveBeenCalled();
    });
    it('uploads, sends with caption and reply id and keeps the asset', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', imageUrl: 'U' });
      const res: any = mockResponse();
      await c.sendMessageImage(mk({ body: { body: 'cap', replyToMessageId: 'r' }, headers: { 'x-offline-op-id': 'o' } }), res, next());
      expect(uploadImage).toHaveBeenCalledWith(file.buffer, 'chat');
      expect(svc.sendMessage).toHaveBeenCalledWith('u1', 'c1', { body: 'cap', imageUrl: 'U', replyToMessageId: 'r' }, 'o');
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
    });
    it('non-string caption/reply are ignored', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', imageUrl: 'U' });
      await c.sendMessageImage(mk({ body: { body: 5, replyToMessageId: {} } }), mockResponse(), next());
      expect(svc.sendMessage.mock.calls[0][2]).toEqual({ body: undefined, imageUrl: 'U', replyToMessageId: undefined });
    });
    it('deletes the new asset when the service dedups to another image url (idempotent replay)', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', imageUrl: 'OLD' });
      await c.sendMessageImage(mk(), mockResponse(), next());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'image');
    });
    it('deletes the uploaded asset and forwards the error when sending fails', async () => {
      const e = new Error('x');
      svc.sendMessage.mockRejectedValue(e);
      const n = next();
      await c.sendMessageImage(mk(), mockResponse(), n);
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'image');
      expect(n).toHaveBeenCalledWith(e);
    });
    it('upload failure -> next(error), nothing to delete', async () => {
      (uploadImage as jest.Mock).mockRejectedValue(new Error('cloud'));
      const n = next();
      await c.sendMessageImage(mk(), mockResponse(), n);
      expect(n).toHaveBeenCalled();
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
    });
  });

  describe('sendMessageFile', () => {
    beforeEach(() => (uploadRawFile as jest.Mock).mockResolvedValue({ url: 'U', publicId: 'P' }));
    it('400 NO_FILE_ATTACHED without file', async () => {
      await c.sendMessageFile(mk({ file: undefined }), mockResponse(), next());
      expect(apiErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, 'NO_FILE_ATTACHED', 'File required');
    });
    it('sends file metadata', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', fileUrl: 'U' });
      const res: any = mockResponse();
      await c.sendMessageFile(mk({ body: { body: 'see', replyToMessageId: 'r' } }), res, next());
      expect(uploadRawFile).toHaveBeenCalledWith(file.buffer, 'chat-files', 'a.pdf');
      expect(svc.sendMessage.mock.calls[0][2]).toEqual({
        body: 'see', file: { url: 'U', name: 'a.pdf', mimeType: 'application/pdf', size: 1 }, replyToMessageId: 'r',
      });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
    });
    it('deletes duplicate upload on replay', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', fileUrl: 'OLD' });
      await c.sendMessageFile(mk(), mockResponse(), next());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'raw');
    });
    it('cleans up on failure', async () => {
      svc.sendMessage.mockRejectedValue(new Error('x'));
      const n = next();
      await c.sendMessageFile(mk(), mockResponse(), n);
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'raw');
      expect(n).toHaveBeenCalled();
    });
  });

  describe('sendMessageAudio', () => {
    beforeEach(() => (uploadAudio as jest.Mock).mockResolvedValue({ url: 'U', publicId: 'P' }));
    it('400 without file', async () => {
      await c.sendMessageAudio(mk({ file: undefined }), mockResponse(), next());
      expect(apiErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, 'NO_FILE_ATTACHED', 'Audio required');
    });
    it('sends audio', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', audioUrl: 'U' });
      const res: any = mockResponse();
      await c.sendMessageAudio(mk(), res, next());
      expect(svc.sendMessage.mock.calls[0][2]).toMatchObject({ audioUrl: 'U' });
      expect(res.json.mock.calls[0][0].message).toBe('Voice message sent');
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
    });
    it('deletes duplicate on replay (video resource type)', async () => {
      svc.sendMessage.mockResolvedValue({ id: 'm', audioUrl: 'OLD' });
      await c.sendMessageAudio(mk(), mockResponse(), next());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'video');
    });
    it('does not try to delete when upload has no publicId', async () => {
      (uploadAudio as jest.Mock).mockResolvedValue({ url: 'U' });
      svc.sendMessage.mockResolvedValue({ id: 'm', audioUrl: 'OLD' });
      await c.sendMessageAudio(mk(), mockResponse(), next());
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
    });
    it('cleanup on failure, none without publicId', async () => {
      svc.sendMessage.mockRejectedValue(new Error('x'));
      await c.sendMessageAudio(mk(), mockResponse(), next());
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('P', 'video');
      jest.clearAllMocks();
      (uploadAudio as jest.Mock).mockResolvedValue({ url: 'U' });
      svc.sendMessage.mockRejectedValue(new Error('x'));
      const n = next();
      await c.sendMessageAudio(mk(), mockResponse(), n);
      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
      expect(n).toHaveBeenCalled();
    });
  });
});

describe('getMediaAsset (proxy)', () => {
  const origFetch = global.fetch;
  afterAll(() => { global.fetch = origFetch; });

  const mkRes = () => {
    const res: any = new EventEmitter();
    res.headersSent = false; res.destroyed = false; res.writableEnded = false;
    res.status = jest.fn(() => res);
    res.setHeader = jest.fn(() => res);
    res.write = jest.fn(() => { res.headersSent = true; return true; });
    res.end = jest.fn(() => { res.writableEnded = true; });
    res.destroy = jest.fn(() => { res.destroyed = true; });
    res.json = jest.fn(() => res);
    return res;
  };
  const streamOf = (chunks: Uint8Array[]) => {
    let i = 0;
    return {
      getReader: () => ({ read: jest.fn(async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true })), cancel: jest.fn().mockResolvedValue(undefined), releaseLock: jest.fn() }),
      cancel: jest.fn().mockResolvedValue(undefined),
    };
  };
  const remoteOf = (chunks: Uint8Array[], headers: Record<string, string> = {}, ok = true) => ({
    ok, body: streamOf(chunks), headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  });
  const asset = (over: any = {}) => ({ url: 'https://res.cloudinary.com/x/a.png', mimeType: 'image/png', fileName: 'a.png', fileSize: 10, ...over });
  const req = (over: any = {}) => mockRequest({ params: { id: 'c1', messageId: 'm1', kind: 'image' }, ...over } as any);
  const lastErr = () => apiErr.mock.calls[0];

  beforeEach(() => {
    svc.getMediaAsset.mockResolvedValue(asset());
    (parseTrustedCloudinaryMediaUrl as jest.Mock).mockReturnValue(new URL('https://res.cloudinary.com/x/a.png'));
    global.fetch = jest.fn().mockResolvedValue(remoteOf([new Uint8Array([1, 2, 3])], { 'content-type': 'image/png' })) as any;
  });

  it.each([
    [{ id: '', messageId: 'm', kind: 'image' }],
    [{ id: 'c', messageId: '', kind: 'image' }],
    [{ id: 'c', messageId: 'm', kind: 'video' }],
    [{ id: 'c', messageId: 'm' }],
  ])('400 for bad params %p', async params => {
    await c.getMediaAsset(mockRequest({ params } as any), mkRes(), next());
    expect(lastErr().slice(2, 5)).toEqual([400, 'BAD_REQUEST', 'Invalid media request']);
    expect(svc.getMediaAsset).not.toHaveBeenCalled();
  });
  it('404 when the url is not a trusted cloudinary url, never fetching', async () => {
    (parseTrustedCloudinaryMediaUrl as jest.Mock).mockReturnValue(null);
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr()[2]).toBe(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('413 when stored size is over 15MB, never fetching', async () => {
    svc.getMediaAsset.mockResolvedValue(asset({ fileSize: 15 * 1024 * 1024 + 1 }));
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr()[2]).toBe(413);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('accepts exactly 15MB and null size', async () => {
    svc.getMediaAsset.mockResolvedValue(asset({ fileSize: 15 * 1024 * 1024 }));
    await c.getMediaAsset(req(), mkRes(), next());
    svc.getMediaAsset.mockResolvedValue(asset({ fileSize: null }));
    await c.getMediaAsset(req(), mkRes(), next());
    expect(apiErr).not.toHaveBeenCalled();
  });
  it('fetches with redirect:error and an abort signal', async () => {
    await c.getMediaAsset(req(), mkRes(), next());
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://res.cloudinary.com/x/a.png');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it('503 when fetch throws', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('net'));
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr().slice(2, 3)).toEqual([503]);
  });
  it('503 when remote not ok, cancelling the body', async () => {
    const r = remoteOf([], {}, false);
    (global.fetch as jest.Mock).mockResolvedValue(r);
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr()[2]).toBe(503);
    expect(r.body.cancel).toHaveBeenCalled();
  });
  it('503 when remote has no body', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, body: null, headers: { get: () => null } });
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr()[2]).toBe(503);
  });
  it('413 when declared content-length is too large', async () => {
    const r = remoteOf([], { 'content-length': String(16 * 1024 * 1024) });
    (global.fetch as jest.Mock).mockResolvedValue(r);
    await c.getMediaAsset(req(), mkRes(), next());
    expect(lastErr()[2]).toBe(413);
    expect(r.body.cancel).toHaveBeenCalled();
  });
  it.each([['abc'], ['-5'], ['1e9'], ['']])('ignores malformed content-length %p', async v => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1])], { 'content-length': v, 'content-type': 'image/png' }));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(apiErr).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
  });
  it('streams chunks with safe headers (image inline, nosniff)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1, 2]), new Uint8Array([3])], { 'content-type': 'image/png' }));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', 'inline');
    expect(res.write).toHaveBeenCalledTimes(2);
    expect(res.end).toHaveBeenCalled();
  });
  it('skips empty chunks', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([undefined as any, new Uint8Array([1])], {}));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(res.write).toHaveBeenCalledTimes(1);
  });
  it('files are forced to download with a sanitised RFC5987 name', async () => {
    svc.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: 'we"ird/na\\me\u0001 (1)*.pdf' }));
    const res = mkRes();
    await c.getMediaAsset(req({ params: { id: 'c1', messageId: 'm1', kind: 'file' } } as any), res, next());
    const cd = res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1];
    expect(cd.startsWith('attachment; filename="download"; filename*=UTF-8\'\'')).toBe(true);
    expect(cd).not.toMatch(/["\\/]\w*\.pdf$/);
    expect(cd).toContain('%28');
    expect(cd).toContain('%2A');
    expect(cd).not.toContain('\u0001');
  });
  it('falls back to message-<id> when the file has no name and caps long names at 180', async () => {
    svc.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: '' }));
    let res = mkRes();
    await c.getMediaAsset(req({ params: { id: 'c1', messageId: 'm1', kind: 'file' } } as any), res, next());
    expect(res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1]).toContain('message-m1');
    svc.getMediaAsset.mockResolvedValue(asset({ mimeType: 'application/pdf', fileName: 'a'.repeat(400) }));
    res = mkRes();
    await c.getMediaAsset(req({ params: { id: 'c1', messageId: 'm1', kind: 'file' } } as any), res, next());
    const cd = res.setHeader.mock.calls.find((x: any) => x[0] === 'Content-Disposition')[1];
    expect(cd.split("UTF-8''")[1].length).toBe(180);
  });
  it.each([
    ['image', 'image/png', 'text/html', 'image/png'],
    ['image', 'text/html', 'image/webp', 'image/webp'],
    ['image', 'image/svg+xml', 'text/html', 'image/jpeg'],
    ['audio', 'audio/ogg; codecs=opus', null, 'audio/ogg'],
    ['audio', 'text/html', 'AUDIO/MPEG', 'audio/mpeg'],
    ['audio', 'x/y', 'x/z', 'audio/mpeg'],
    ['file', 'application/pdf', null, 'application/pdf'],
    ['file', 'text/html', 'application/zip', 'application/zip'],
    ['file', 'text/html', 'text/html', 'application/octet-stream'],
    ['file', 'image/png', null, 'application/octet-stream'],
  ])('content type for %s stored=%s remote=%s -> %s', async (kind, stored, remote, expected) => {
    svc.getMediaAsset.mockResolvedValue(asset({ mimeType: stored }));
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1])], remote ? { 'content-type': remote } : {}));
    const res = mkRes();
    await c.getMediaAsset(req({ params: { id: 'c1', messageId: 'm1', kind } } as any), res, next());
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', expected);
  });
  it.each(['image/avif', 'image/gif', 'image/jpeg', 'image/webp'])('image mime %s allowed', async m => {
    svc.getMediaAsset.mockResolvedValue(asset({ mimeType: m }));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', m);
  });
  it('413 and cancel when the streamed bytes exceed the limit before headers are sent', async () => {
    const big = new Uint8Array(16 * 1024 * 1024);
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([big]));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(lastErr()[2]).toBe(413);
    expect(res.write).not.toHaveBeenCalled();
  });
  it('destroys the response when the limit is exceeded after bytes were sent', async () => {
    const half = new Uint8Array(9 * 1024 * 1024);
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([half, half]));
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    expect(res.destroy).toHaveBeenCalled();
    expect(apiErr).not.toHaveBeenCalled();
  });
  it('waits for drain on backpressure', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1]), new Uint8Array([2])]));
    const res = mkRes();
    res.write.mockImplementationOnce(() => { res.headersSent = true; setImmediate(() => res.emit('drain')); return false; });
    res.write.mockImplementation(() => true);
    await c.getMediaAsset(req(), res, next());
    expect(res.write).toHaveBeenCalledTimes(2);
    expect(res.end).toHaveBeenCalled();
    expect(res.listenerCount('drain')).toBe(0);
  });
  it('client closing during backpressure destroys the stream without hanging', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1])]));
    const res = mkRes();
    res.write.mockImplementationOnce(() => { res.headersSent = true; setImmediate(() => res.emit('close')); return false; });
    await c.getMediaAsset(req(), res, next());
    expect(res.destroy).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });
  it('write error during backpressure destroys the response', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(remoteOf([new Uint8Array([1])]));
    const res = mkRes();
    res.write.mockImplementationOnce(() => { res.headersSent = true; setImmediate(() => res.emit('error', new Error('sock'))); return false; });
    await c.getMediaAsset(req(), res, next());
    expect(res.destroy).toHaveBeenCalled();
  });
  it('read failure before headers -> 503', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, headers: { get: () => null }, body: {
      getReader: () => ({ read: jest.fn().mockRejectedValue(new Error('r')), cancel: jest.fn(), releaseLock: jest.fn() }), cancel: jest.fn() } });
    const res = mkRes();
    res.headersSent = false;
    await c.getMediaAsset(req(), res, next());
    expect(lastErr()[2]).toBe(503);
  });
  it('read failure after headers destroys the response (once)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, headers: { get: () => null }, body: {
      getReader: () => ({ read: jest.fn().mockRejectedValue(new Error('r')), cancel: jest.fn(), releaseLock: jest.fn() }), cancel: jest.fn() } });
    const res = mkRes();
    res.headersSent = true;
    await c.getMediaAsset(req(), res, next());
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  it('read failure when already destroyed does nothing more', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, headers: { get: () => null }, body: {
      getReader: () => ({ read: jest.fn().mockRejectedValue(new Error('r')), cancel: jest.fn(), releaseLock: jest.fn() }), cancel: jest.fn() } });
    const res = mkRes();
    res.headersSent = true; res.destroyed = true;
    await c.getMediaAsset(req(), res, next());
    expect(res.destroy).not.toHaveBeenCalled();
  });
  it('aborts the upstream fetch when the client disconnects mid-stream', async () => {
    let signal: AbortSignal | undefined;
    (global.fetch as jest.Mock).mockImplementation(async (_u: string, init: any) => { signal = init.signal; return remoteOf([new Uint8Array([1])]); });
    const res = mkRes();
    res.write.mockImplementation(() => { res.headersSent = true; res.emit('close'); return true; });
    await c.getMediaAsset(req(), res, next());
    expect(signal!.aborted).toBe(true);
    expect(res.listenerCount('close')).toBe(0);
  });
  it('does not abort after the response ended normally', async () => {
    let signal: AbortSignal | undefined;
    (global.fetch as jest.Mock).mockImplementation(async (_u: string, init: any) => { signal = init.signal; return remoteOf([new Uint8Array([1])]); });
    const res = mkRes();
    await c.getMediaAsset(req(), res, next());
    res.emit('close');
    expect(signal!.aborted).toBe(false);
  });
  it('service error (e.g. not a participant) -> next(error)', async () => {
    const e = new Error('forbidden');
    svc.getMediaAsset.mockRejectedValue(e);
    const n = next();
    await c.getMediaAsset(req(), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('unauthenticated -> next(error) before touching the service', async () => {
    (requireUser as jest.Mock).mockImplementation(() => { throw new Error('unauth'); });
    const n = next();
    await c.getMediaAsset(req(), mkRes(), n);
    expect(n).toHaveBeenCalled();
    expect(svc.getMediaAsset).not.toHaveBeenCalled();
  });
});
