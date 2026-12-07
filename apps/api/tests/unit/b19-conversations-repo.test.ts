/** Coverage batch 19: conversations.repository leftovers (prisma mocked). */
jest.mock('../../src/config/prisma', () => {
  const m = () => ({ findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn(), update: jest.fn(), count: jest.fn(), updateMany: jest.fn() });
  const tx = { message: m(), conversation: m() };
  return {
    prisma: {
      conversation: m(), message: m(), conversationUserSetting: m(), messagePin: m(), messageStar: m(), messageReaction: m(),
      $queryRaw: jest.fn(),
      $transaction: jest.fn(async (fn: any) => fn(tx)),
      __tx: tx,
    },
  };
});
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({
  extractCloudinaryPublicId: jest.fn(),
  queueCloudinaryAssetCleanup: jest.fn(),
}));

import { conversationsRepository as C, messagesRepository as M } from '../../src/modules/engagement/conversations/conversations.repository';
import { prisma } from '../../src/config/prisma';
import { extractCloudinaryPublicId, queueCloudinaryAssetCleanup } from '../../src/shared/media/cloudinaryHelpers';

const p: any = prisma;
const tx: any = p.__tx;
const extract = extractCloudinaryPublicId as jest.Mock;
const queue = queueCloudinaryAssetCleanup as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  p.$transaction.mockImplementation(async (fn: any) => fn(tx));
});

describe('findByIdForUser', () => {
  it('null when missing', async () => {
    p.conversation.findUnique.mockResolvedValue(null);
    await expect(C.findByIdForUser('c1', 'u1')).resolves.toBeNull();
  });
  it('returns the caller settings and strips userSettings; asks only for the caller', async () => {
    const mySettings = { pinnedAt: new Date(), archivedAt: null, deletedAt: null, mutedUntil: null };
    p.conversation.findUnique.mockResolvedValue({ id: 'c1', buyerId: 'u1', userSettings: [mySettings] });
    const r: any = await C.findByIdForUser('c1', 'u1');
    expect(r.mySettings).toBe(mySettings);
    expect(r.userSettings).toBeUndefined();
    expect(r.id).toBe('c1');
    const arg = p.conversation.findUnique.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'c1' });
    expect(arg.include.userSettings).toMatchObject({ where: { userId: 'u1' }, take: 1 });
  });
  it('mySettings is null when the caller has none', async () => {
    p.conversation.findUnique.mockResolvedValue({ id: 'c1', userSettings: [] });
    expect(((await C.findByIdForUser('c1', 'u1')) as any).mySettings).toBeNull();
  });
});

describe('user settings helpers', () => {
  it('getUserSetting uses the composite key', async () => {
    p.conversationUserSetting.findUnique.mockResolvedValue({ x: 1 });
    await expect(C.getUserSetting('c1', 'u1')).resolves.toEqual({ x: 1 });
    expect(p.conversationUserSetting.findUnique).toHaveBeenCalledWith({ where: { conversationId_userId: { conversationId: 'c1', userId: 'u1' } } });
  });
  it('upsertUserSetting creates with ids + data and updates with data only', async () => {
    const d = new Date();
    await C.upsertUserSetting('c1', 'u1', { pinnedAt: d });
    expect(p.conversationUserSetting.upsert).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId: 'c1', userId: 'u1' } },
      create: { conversationId: 'c1', userId: 'u1', pinnedAt: d },
      update: { pinnedAt: d },
    });
  });
  it('deleteUserSetting deletes by both ids', async () => {
    await C.deleteUserSetting('c1', 'u1');
    expect(p.conversationUserSetting.deleteMany).toHaveBeenCalledWith({ where: { conversationId: 'c1', userId: 'u1' } });
  });
  it.each([
    ['future mute', new Date(Date.now() + 60_000), true],
    ['expired mute', new Date(Date.now() - 60_000), false],
    ['null mute', null, false],
  ])('isMuted: %s -> %s', async (_n, mutedUntil, expected) => {
    p.conversationUserSetting.findUnique.mockResolvedValue({ mutedUntil });
    await expect(C.isMuted('c1', 'u1')).resolves.toBe(expected);
  });
  it('isMuted false with no settings row', async () => {
    p.conversationUserSetting.findUnique.mockResolvedValue(null);
    await expect(C.isMuted('c1', 'u1')).resolves.toBe(false);
  });
});

describe('messagesRepository.softDelete', () => {
  const run = async (row: any) => {
    tx.message.update.mockResolvedValue(row);
    return M.softDelete('m1');
  };
  it('soft-deletes with a timestamp and queues nothing for a text message', async () => {
    const row = { id: 'm1', imageUrl: null, audioUrl: null, fileUrl: null };
    await expect(run(row)).resolves.toBe(row);
    expect(tx.message.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { deletedAt: expect.any(Date) } });
    expect(queue).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
  });
  it('queues image, audio (video) and file (raw, extension kept) cleanup in one transaction', async () => {
    extract.mockImplementation((url: string) => `pid:${url}`);
    await run({ id: 'm1', imageUrl: 'I', audioUrl: 'A', fileUrl: 'F' });
    expect(extract).toHaveBeenCalledWith('F', { preserveExtension: true });
    expect(queue.mock.calls).toEqual([
      ['pid:I', 'image', tx], ['pid:A', 'video', tx], ['pid:F', 'raw', tx],
    ]);
  });
  it('skips assets whose public id cannot be extracted', async () => {
    extract.mockReturnValueOnce(null).mockReturnValueOnce('aud');
    await run({ id: 'm1', imageUrl: 'bad', audioUrl: 'ok', fileUrl: null });
    expect(queue.mock.calls).toEqual([['aud', 'video', tx]]);
  });
  it('propagates queue failures (transaction rolls back)', async () => {
    extract.mockReturnValue('x'); queue.mockRejectedValueOnce(new Error('queue down'));
    await expect(run({ id: 'm1', imageUrl: 'I' })).rejects.toThrow('queue down');
  });
});

describe('messagesRepository simple queries', () => {
  it('findById', async () => {
    p.message.findUnique.mockResolvedValue({ id: 'm1' });
    await expect(M.findById('m1')).resolves.toEqual({ id: 'm1' });
    expect(p.message.findUnique).toHaveBeenCalledWith({ where: { id: 'm1' } });
  });
  it('findBySenderAndOperationId uses the composite idempotency key', async () => {
    await M.findBySenderAndOperationId('u1', 'op1');
    const a = p.message.findUnique.mock.calls[0][0];
    expect(a.where).toEqual({ senderId_clientOperationId: { senderId: 'u1', clientOperationId: 'op1' } });
    expect(a.include.replyToMessage).toBeDefined();
  });
  it.each([[undefined, 100], [50, 50], [0, 1], [-5, 1], [500, 100]])('findMediaByConversationId limit %p -> take %p', async (limit, take) => {
    await M.findMediaByConversationId('c1', limit as any);
    const a = p.message.findMany.mock.calls[0][0];
    expect(a.take).toBe(take);
    expect(a.where).toMatchObject({ conversationId: 'c1', deletedAt: null });
    expect(a.where.OR).toHaveLength(3);
    expect(a.orderBy).toEqual({ createdAt: 'desc' });
  });
  it('pinMessage upserts and resolves undefined', async () => {
    p.messagePin.upsert.mockResolvedValue({ big: 'row' });
    await expect(M.pinMessage('m1', 'u1')).resolves.toBeUndefined();
    const a = p.messagePin.upsert.mock.calls[0][0];
    expect(a.where).toEqual({ messageId: 'm1' }); expect(a.create).toEqual({ messageId: 'm1', pinnedById: 'u1' });
    expect(a.update).toMatchObject({ pinnedById: 'u1', createdAt: expect.any(Date) });
  });
  it('unpinMessage', async () => {
    p.messagePin.deleteMany.mockResolvedValue({ count: 1 });
    await expect(M.unpinMessage('m1')).resolves.toBeUndefined();
    expect(p.messagePin.deleteMany).toHaveBeenCalledWith({ where: { messageId: 'm1' } });
  });
  it('starMessage is an idempotent upsert; unstar deletes', async () => {
    p.messageStar.upsert.mockResolvedValue({}); p.messageStar.deleteMany.mockResolvedValue({});
    await expect(M.starMessage('m1', 'u1')).resolves.toBeUndefined();
    expect(p.messageStar.upsert).toHaveBeenCalledWith({ where: { messageId_userId: { messageId: 'm1', userId: 'u1' } }, create: { messageId: 'm1', userId: 'u1' }, update: {} });
    await expect(M.unstarMessage('m1', 'u1')).resolves.toBeUndefined();
    expect(p.messageStar.deleteMany).toHaveBeenCalledWith({ where: { messageId: 'm1', userId: 'u1' } });
  });
  it('setReaction(active) upserts; inactive deletes', async () => {
    p.messageReaction.upsert.mockResolvedValue({}); p.messageReaction.deleteMany.mockResolvedValue({});
    await expect(M.setReaction('m1', 'u1', '👍', true)).resolves.toBeUndefined();
    expect(p.messageReaction.upsert).toHaveBeenCalledWith({ where: { messageId_userId_emoji: { messageId: 'm1', userId: 'u1', emoji: '👍' } }, create: { messageId: 'm1', userId: 'u1', emoji: '👍' }, update: {} });
    expect(p.messageReaction.deleteMany).not.toHaveBeenCalled();
    await expect(M.setReaction('m1', 'u1', '👍', false)).resolves.toBeUndefined();
    expect(p.messageReaction.deleteMany).toHaveBeenCalledWith({ where: { messageId: 'm1', userId: 'u1', emoji: '👍' } });
  });
  it('findManyReactions selects only userId + emoji', async () => {
    p.messageReaction.findMany.mockResolvedValue([{ userId: 'u', emoji: 'e' }]);
    await expect(M.findManyReactions('m1')).resolves.toEqual([{ userId: 'u', emoji: 'e' }]);
    expect(p.messageReaction.findMany).toHaveBeenCalledWith({ where: { messageId: 'm1' }, select: { userId: true, emoji: true } });
  });
});
