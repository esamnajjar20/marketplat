import { storiesService as svc } from '../../src/modules/engagement/stories/stories.service';
import { Prisma } from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { storiesRepository } from '../../src/modules/engagement/stories/stories.repository';
import { followsService } from '../../src/modules/engagement/follows/follows.service';
import { blockedUsersService } from '../../src/modules/trust/blocked-users/blocked-users.service';
import { uploadImage } from '../../src/config/cloudinary';
import { deleteCloudinaryAsset } from '../../src/shared/media/cloudinaryHelpers';

jest.mock('../../src/config/prisma', () => ({
  prisma: { user: { findUnique: jest.fn() }, storyView: { findMany: jest.fn() }, story: { findUnique: jest.fn() }, $transaction: jest.fn() },
}));
jest.mock('../../src/modules/engagement/stories/stories.repository', () => ({
  storiesRepository: {
    listActiveForUser: jest.fn(), listActiveAuthorIdsForFeed: jest.fn(), listActiveForUsers: jest.fn(),
    findActiveById: jest.fn(), createView: jest.fn(), findById: jest.fn(), delete: jest.fn(), listViewers: jest.fn(),
  },
}));
jest.mock('../../src/modules/engagement/follows/follows.service', () => ({ followsService: { status: jest.fn() } }));
jest.mock('../../src/modules/trust/blocked-users/blocked-users.service', () => ({ blockedUsersService: { isBlockedEitherDirection: jest.fn() } }));
jest.mock('../../src/config/cloudinary', () => ({ uploadImage: jest.fn() }));
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({ deleteCloudinaryAsset: jest.fn() }));

const P: any = prisma, S: any = storiesRepository, F: any = followsService, B: any = blockedUsersService;
const day = new Date('2026-01-02T00:00:00Z'), earlier = new Date('2026-01-01T00:00:00Z');
const row = (id: string, userId: string, vis = 'PUBLIC', createdAt = day) => ({ id, userId, visibility: vis, createdAt, user: { id: userId }, mediaUrl: null, text: id, background: null, expiresAt: day, _count: { views: 2 } });

beforeEach(() => {
  jest.resetAllMocks();
  P.storyView.findMany.mockResolvedValue([]);
});

describe('create', () => {
  const txOk = (count: number) => P.$transaction.mockImplementation(async (cb: any) => cb({ story: { count: jest.fn().mockResolvedValue(count), create: jest.fn().mockResolvedValue({ id: 'new' }) } }));
  it.each([[{}], [{ text: '   ' }], [{ text: '' }]])('requires content %j', async (input) => {
    await expect(svc.create('u', { visibility: 'PUBLIC', ...input } as any)).rejects.toMatchObject({ code: 'STORY_CONTENT_REQUIRED' });
    expect(uploadImage).not.toHaveBeenCalled();
  });
  it('creates a text story and shapes it', async () => {
    txOk(0);
    P.story.findUnique.mockResolvedValue({ ...row('new', 'u'), views: [] });
    const out: any = await svc.create('u', { text: ' hi ', background: ' red ', visibility: 'PUBLIC' } as any);
    expect(out).toMatchObject({ id: 'new', isOwner: true, viewCount: 2, viewed: false });
  });
  it('uploads an image first', async () => {
    txOk(0);
    (uploadImage as jest.Mock).mockResolvedValue({ url: 'u.png', publicId: 'pid' });
    P.story.findUnique.mockResolvedValue({ ...row('new', 'u'), views: [{}] });
    const out: any = await svc.create('u', { visibility: 'FOLLOWERS' } as any, { buffer: Buffer.from('x') } as any);
    expect(uploadImage).toHaveBeenCalledWith(expect.any(Buffer), 'stories');
    expect(out.viewed).toBe(true);
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
  it('rejects at the 20 story limit and removes the uploaded asset', async () => {
    txOk(20);
    (uploadImage as jest.Mock).mockResolvedValue({ url: 'u.png', publicId: 'pid' });
    await expect(svc.create('u', { visibility: 'PUBLIC' } as any, { buffer: Buffer.from('x') } as any)).rejects.toMatchObject({ code: 'STORY_LIMIT_REACHED' });
    expect(deleteCloudinaryAsset).toHaveBeenCalledWith('pid', 'image');
  });
  it('does not delete anything when the limit error has no upload', async () => {
    txOk(25);
    await expect(svc.create('u', { text: 'x', visibility: 'PUBLIC' } as any)).rejects.toMatchObject({ code: 'STORY_LIMIT_REACHED' });
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
  it('allows 19 active stories', async () => {
    txOk(19);
    P.story.findUnique.mockResolvedValue(row('new', 'u'));
    await expect(svc.create('u', { text: 'x', visibility: 'PUBLIC' } as any)).resolves.toBeDefined();
  });
  it('retries serialization conflicts then succeeds', async () => {
    const ok = { story: { count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({ id: 'n' }) } };
    const conflict = new Prisma.PrismaClientKnownRequestError('c', { code: 'P2034', clientVersion: 'x' });
    let n = 0;
    P.$transaction.mockImplementation(async (cb: any) => { if (n++ < 2) throw conflict; return cb(ok); });
    P.story.findUnique.mockResolvedValue(row('n', 'u'));
    await svc.create('u', { text: 'x', visibility: 'PUBLIC' } as any);
    expect(P.$transaction).toHaveBeenCalledTimes(3);
  });
  it('gives up after three serialization conflicts', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('c', { code: 'P2034', clientVersion: 'x' });
    P.$transaction.mockRejectedValue(conflict);
    await expect(svc.create('u', { text: 'x', visibility: 'PUBLIC' } as any)).rejects.toBe(conflict);
    expect(P.$transaction).toHaveBeenCalledTimes(3);
  });
  it('does not retry other errors', async () => {
    const e = new Error('db');
    P.$transaction.mockRejectedValue(e);
    await expect(svc.create('u', { text: 'x', visibility: 'PUBLIC' } as any)).rejects.toBe(e);
    expect(P.$transaction).toHaveBeenCalledTimes(1);
  });
  it('keeps the uploaded asset when failure happens after persisting', async () => {
    txOk(0);
    (uploadImage as jest.Mock).mockResolvedValue({ url: 'u', publicId: 'pid' });
    P.story.findUnique.mockRejectedValue(new Error('read'));
    await expect(svc.create('u', { visibility: 'PUBLIC' } as any, { buffer: Buffer.from('x') } as any)).rejects.toThrow('read');
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
  it('propagates upload failure without cleanup', async () => {
    (uploadImage as jest.Mock).mockRejectedValue(new Error('cdn'));
    await expect(svc.create('u', { visibility: 'PUBLIC' } as any, { buffer: Buffer.from('x') } as any)).rejects.toThrow('cdn');
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
  it('passes trimmed text and expiry about 24h ahead', async () => {
    let data: any;
    P.$transaction.mockImplementation(async (cb: any) => cb({ story: { count: async () => 0, create: async (a: any) => { data = a.data; return { id: 'n' }; } } }));
    P.story.findUnique.mockResolvedValue(row('n', 'u'));
    await svc.create('u', { text: '  yo ', background: '  ', visibility: 'FOLLOWERS' } as any);
    expect(data.text).toBe('yo'); expect(data.background).toBeNull(); expect(data.visibility).toBe('FOLLOWERS');
    expect(data.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3600e3);
    expect(data.user).toEqual({ connect: { id: 'u' } });
  });
});

describe('feed', () => {
  it('groups by author, own first, unseen next, then newest', async () => {
    S.listActiveAuthorIdsForFeed.mockResolvedValue(['a', 'b', 'u', 'c']);
    S.listActiveForUsers.mockResolvedValue([
      row('s1', 'a', 'PUBLIC', earlier), row('s2', 'b', 'PUBLIC', day), row('s3', 'u', 'PUBLIC', earlier),
      row('s4', 'c', 'PUBLIC', new Date('2026-01-03')), row('s5', 'a', 'PUBLIC', day),
    ]);
    P.storyView.findMany.mockResolvedValue([{ storyId: 's2' }, { storyId: 's4' }]);
    const out: any = await svc.feed('u');
    expect(out.map((g: any) => g.user.id)).toEqual(['u', 'a', 'c', 'b']);
    const a = out.find((g: any) => g.user.id === 'a');
    expect(a.stories).toHaveLength(2);
    expect(a.hasUnseen).toBe(true);
    expect(a.latestCreatedAt).toEqual(day);
    expect(out.find((g: any) => g.user.id === 'b').hasUnseen).toBe(false);
    expect(out[0].hasUnseen).toBe(false);
    expect(out.find((g: any) => g.user.id === 'b').stories[0].viewed).toBe(true);
    expect(S.listActiveAuthorIdsForFeed).toHaveBeenCalledWith('u', 50);
    expect(S.listActiveForUsers).toHaveBeenCalledWith(['a', 'b', 'u', 'c'], 20);
  });
  it('empty feed', async () => {
    S.listActiveAuthorIdsForFeed.mockResolvedValue([]);
    S.listActiveForUsers.mockResolvedValue([]);
    expect(await svc.feed('u')).toEqual([]);
  });
  it('sorts two unseen groups by recency, b before a when b newer', async () => {
    S.listActiveAuthorIdsForFeed.mockResolvedValue(['a', 'b']);
    S.listActiveForUsers.mockResolvedValue([row('1', 'a', 'PUBLIC', earlier), row('2', 'b', 'PUBLIC', day)]);
    const out: any = await svc.feed('u');
    expect(out.map((g: any) => g.user.id)).toEqual(['b', 'a']);
  });
  it('seen groups sort after unseen ones', async () => {
    S.listActiveAuthorIdsForFeed.mockResolvedValue(['a', 'b']);
    S.listActiveForUsers.mockResolvedValue([row('1', 'a', 'PUBLIC', day), row('2', 'b', 'PUBLIC', earlier)]);
    P.storyView.findMany.mockResolvedValue([{ storyId: '1' }]);
    const out: any = await svc.feed('u');
    expect(out.map((g: any) => g.user.id)).toEqual(['b', 'a']);
  });
});

describe('userStories', () => {
  const user = (o: any = {}) => ({ id: 'a', isActive: true, sellerProfile: null, ...o });
  it('404 unknown', async () => {
    P.user.findUnique.mockResolvedValue(null);
    await expect(svc.userStories('v', 'a')).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
  });
  it.each([[{ isActive: false }], [{ sellerProfile: { suspended: true } }]])('403 for unavailable account %j', async (o) => {
    P.user.findUnique.mockResolvedValue(user(o));
    await expect(svc.userStories('v', 'a')).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });
  });
  it('anonymous viewer sees only public stories, no view lookup', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([row('p', 'a', 'PUBLIC'), row('f', 'a', 'FOLLOWERS')]);
    const out: any = await svc.userStories(null, 'a');
    expect(out.map((s: any) => s.id)).toEqual(['p']);
    expect(P.storyView.findMany).not.toHaveBeenCalled();
    expect(out[0].isOwner).toBe(false);
  });
  it('owner sees all without follow or block lookups', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([row('p', 'a', 'PUBLIC'), row('f', 'a', 'FOLLOWERS')]);
    const out: any = await svc.userStories('a', 'a');
    expect(out).toHaveLength(2);
    expect(B.isBlockedEitherDirection).not.toHaveBeenCalled();
    expect(F.status).not.toHaveBeenCalled();
    expect(out[0].isOwner).toBe(true);
  });
  it('follower sees follower-only stories and viewed flags', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([row('p', 'a', 'PUBLIC'), row('f', 'a', 'FOLLOWERS')]);
    B.isBlockedEitherDirection.mockResolvedValue(false);
    F.status.mockResolvedValue(true);
    P.storyView.findMany.mockResolvedValue([{ storyId: 'f' }]);
    const out: any = await svc.userStories('v', 'a');
    expect(out.map((s: any) => [s.id, s.viewed])).toEqual([['p', false], ['f', true]]);
    expect(F.status).toHaveBeenCalledTimes(1);
  });
  it('non follower sees only public', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([row('p', 'a', 'PUBLIC'), row('f', 'a', 'FOLLOWERS')]);
    B.isBlockedEitherDirection.mockResolvedValue(false);
    F.status.mockResolvedValue(false);
    expect((await svc.userStories('v', 'a') as any).map((s: any) => s.id)).toEqual(['p']);
  });
  it('a blocked follower sees only public and no follow lookup happens', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([row('p', 'a', 'PUBLIC'), row('f', 'a', 'FOLLOWERS')]);
    B.isBlockedEitherDirection.mockResolvedValue(true);
    expect((await svc.userStories('v', 'a') as any).map((s: any) => s.id)).toEqual(['p']);
    expect(F.status).not.toHaveBeenCalled();
  });
  it('returns [] when nothing is active', async () => {
    P.user.findUnique.mockResolvedValue(user());
    S.listActiveForUser.mockResolvedValue([]);
    expect(await svc.userStories('v', 'a')).toEqual([]);
  });
});

describe('view', () => {
  const author = (o: any = {}) => ({ isActive: true, sellerProfile: null, ...o });
  it('404 for expired or unknown story', async () => {
    S.findActiveById.mockResolvedValue(null);
    await expect(svc.view('v', 's')).rejects.toMatchObject({ code: 'STORY_NOT_FOUND' });
  });
  it.each([[null], [author({ isActive: false })], [author({ sellerProfile: { suspended: true } })]])('403 for unavailable author %j', async (a) => {
    S.findActiveById.mockResolvedValue(row('s', 'a'));
    P.user.findUnique.mockResolvedValue(a);
    await expect(svc.view('v', 's')).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });
    expect(S.createView).not.toHaveBeenCalled();
  });
  it('public story is viewable and recorded', async () => {
    S.findActiveById.mockResolvedValue(row('s', 'a', 'PUBLIC'));
    P.user.findUnique.mockResolvedValue(author());
    expect(await svc.view('v', 's')).toEqual({ storyId: 's', viewed: true });
    expect(S.createView).toHaveBeenCalledWith('s', 'v');
  });
  it('owner can view own follower story', async () => {
    S.findActiveById.mockResolvedValue(row('s', 'a', 'FOLLOWERS'));
    P.user.findUnique.mockResolvedValue(author());
    await expect(svc.view('a', 's')).resolves.toEqual({ storyId: 's', viewed: true });
  });
  it('follower can view', async () => {
    S.findActiveById.mockResolvedValue(row('s', 'a', 'FOLLOWERS'));
    P.user.findUnique.mockResolvedValue(author());
    B.isBlockedEitherDirection.mockResolvedValue(false);
    F.status.mockResolvedValue(true);
    await expect(svc.view('v', 's')).resolves.toBeDefined();
  });
  it('non follower is refused', async () => {
    S.findActiveById.mockResolvedValue(row('s', 'a', 'FOLLOWERS'));
    P.user.findUnique.mockResolvedValue(author());
    B.isBlockedEitherDirection.mockResolvedValue(false);
    F.status.mockResolvedValue(false);
    await expect(svc.view('v', 's')).rejects.toMatchObject({ code: 'STORY_NOT_VISIBLE' });
    expect(S.createView).not.toHaveBeenCalled();
  });
  it('blocked viewer is refused even if following', async () => {
    S.findActiveById.mockResolvedValue(row('s', 'a', 'FOLLOWERS'));
    P.user.findUnique.mockResolvedValue(author());
    B.isBlockedEitherDirection.mockResolvedValue(true);
    F.status.mockResolvedValue(true);
    await expect(svc.view('v', 's')).rejects.toMatchObject({ code: 'STORY_NOT_VISIBLE' });
  });
});

describe('delete', () => {
  it.each([[null], [{ userId: 'other' }]])('404 for %j', async (s) => {
    S.findById.mockResolvedValue(s);
    await expect(svc.delete('u', 's')).rejects.toMatchObject({ code: 'STORY_NOT_FOUND' });
    expect(S.delete).not.toHaveBeenCalled();
  });
  it('404 when nothing was deleted (race)', async () => {
    S.findById.mockResolvedValue({ userId: 'u', mediaPublicId: 'm' });
    S.delete.mockResolvedValue({ count: 0 });
    await expect(svc.delete('u', 's')).rejects.toMatchObject({ code: 'STORY_NOT_FOUND' });
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
  it('removes the media asset', async () => {
    S.findById.mockResolvedValue({ userId: 'u', mediaPublicId: 'm' });
    S.delete.mockResolvedValue({ count: 1 });
    await svc.delete('u', 's');
    expect(S.delete).toHaveBeenCalledWith('s', 'u');
    expect(deleteCloudinaryAsset).toHaveBeenCalledWith('m', 'image');
  });
  it('text story has no media to remove', async () => {
    S.findById.mockResolvedValue({ userId: 'u', mediaPublicId: null });
    S.delete.mockResolvedValue({ count: 1 });
    await svc.delete('u', 's');
    expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
  });
});

describe('viewers', () => {
  it.each([[null], [{ userId: 'other' }]])('404 for %j', async (s) => {
    S.findById.mockResolvedValue(s);
    await expect(svc.viewers('u', 's')).rejects.toMatchObject({ code: 'STORY_NOT_FOUND' });
  });
  it('lists viewers for the owner', async () => {
    S.findById.mockResolvedValue({ userId: 'u' });
    S.listViewers.mockResolvedValue([{ id: 'x' }]);
    expect(await svc.viewers('u', 's')).toEqual([{ id: 'x' }]);
  });
});
