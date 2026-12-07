import { storiesController as C } from '../../src/modules/engagement/stories/stories.controller';
import { storiesService } from '../../src/modules/engagement/stories/stories.service';
import { quickRepliesService as Q, quickRepliesRouter } from '../../src/modules/engagement/quick-replies/quick-replies';
import { prisma } from '../../src/config/prisma';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/modules/engagement/stories/stories.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/engagement/stories/stories.service', () => ({
  storiesService: { feed: jest.fn(), create: jest.fn(), userStories: jest.fn(), view: jest.fn(), delete: jest.fn(), viewers: jest.fn() },
}));
jest.mock('../../src/middlewares/auth.middleware', () => ({ authenticate: (_q: any, _s: any, n: any) => n() }));
jest.mock('../../src/middlewares/cacheControl.middleware', () => ({ CACHE: { NONE: (_q: any, _s: any, n: any) => n() } }));
jest.mock('../../src/config/prisma', () => ({
  prisma: { quickReply: { findMany: jest.fn(), count: jest.fn(), create: jest.fn(), updateMany: jest.fn(), findUniqueOrThrow: jest.fn(), deleteMany: jest.fn() } },
}));

const S: any = storiesService;
const P: any = prisma;
const mk = (o: any = {}) => ({ user: { userId: 'u1' }, body: {}, params: { id: 's1', userId: 'o1' }, ...o }) as any;
const code = async (p: Promise<any>) => p.then(() => 'ok', (e: any) => e.code ?? e.message);

beforeEach(() => {
  jest.clearAllMocks();
  Object.values(S).forEach((f: any) => f.mockReset());
  Object.values(P.quickReply).forEach((f: any) => f.mockReset());
});

describe('storiesController', () => {
  it('feed', async () => {
    S.feed.mockResolvedValue([1]);
    const res = mkRes(); await C.feed(mk(), res, jest.fn());
    expect(S.feed).toHaveBeenCalledWith('u1');
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Stories fetched', data: [1] });
  });
  it('create passes the uploaded file (or undefined) and answers 201', async () => {
    S.create.mockResolvedValue({ id: 's' });
    const res = mkRes(); const file = { path: 'f' };
    await C.create(mk({ body: { caption: 'c' }, file }), res, jest.fn());
    expect(S.create).toHaveBeenCalledWith('u1', { caption: 'c' }, file);
    expect(res.status).toHaveBeenCalledWith(201);
    await C.create(mk(), mkRes(), jest.fn());
    expect(S.create.mock.calls[1][2]).toBeUndefined();
  });
  it('userStories works for anonymous viewers', async () => {
    S.userStories.mockResolvedValue([]);
    await C.userStories(mk(), mkRes(), jest.fn());
    expect(S.userStories).toHaveBeenCalledWith('u1', 'o1');
    await C.userStories(mk({ user: undefined }), mkRes(), jest.fn());
    expect(S.userStories).toHaveBeenLastCalledWith(null, 'o1');
  });
  it('view / delete / viewers', async () => {
    S.view.mockResolvedValue({ v: 1 }); S.viewers.mockResolvedValue([2]); S.delete.mockResolvedValue(undefined);
    const r1 = mkRes(); await C.view(mk(), r1, jest.fn());
    expect(S.view).toHaveBeenCalledWith('u1', 's1');
    expect(r1.json.mock.calls[0][0].message).toBe('Story viewed');
    const r2 = mkRes(); await C.delete(mk(), r2, jest.fn());
    expect(S.delete).toHaveBeenCalledWith('u1', 's1');
    expect(r2.json.mock.calls[0][0]).toMatchObject({ message: 'Story deleted', data: null });
    const r3 = mkRes(); await C.viewers(mk(), r3, jest.fn());
    expect(S.viewers).toHaveBeenCalledWith('u1', 's1');
    expect(r3.json.mock.calls[0][0].data).toEqual([2]);
  });
  it.each(['feed', 'create', 'view', 'delete', 'viewers'])('%s forwards 401', async h => {
    const n = jest.fn(); await (C as any)[h](mk({ user: undefined }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });
  it.each(['feed', 'create', 'userStories', 'view', 'delete', 'viewers'])('%s forwards service errors without responding', async h => {
    const e = new Error('svc');
    Object.values(S).forEach((f: any) => f.mockRejectedValue(e));
    const n = jest.fn(); const res = mkRes();
    await (C as any)[h](mk(), res, n);
    expect(n).toHaveBeenCalledWith(e);
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe('quickRepliesService', () => {
  it('list is capped at 20 and stably ordered', async () => {
    P.quickReply.findMany.mockResolvedValue([1]);
    await expect(Q.list('u1')).resolves.toEqual([1]);
    expect(P.quickReply.findMany).toHaveBeenCalledWith({ where: { userId: 'u1' }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: 20 });
  });
  it('create appends at the end and enforces the 20 cap', async () => {
    P.quickReply.count.mockResolvedValue(3);
    P.quickReply.create.mockResolvedValue({ id: 'q' });
    await Q.create('u1', { title: 't', body: 'b' });
    expect(P.quickReply.create).toHaveBeenCalledWith({ data: { userId: 'u1', title: 't', body: 'b', sortOrder: 3 } });
    P.quickReply.count.mockResolvedValue(20);
    expect(await code(Q.create('u1', { title: 't', body: 'b' }))).toBe('QUICK_REPLY_LIMIT_REACHED');
    expect(P.quickReply.create).toHaveBeenCalledTimes(1);
  });
  it('update is scoped to the owner and 404s otherwise', async () => {
    P.quickReply.updateMany.mockResolvedValue({ count: 1 });
    P.quickReply.findUniqueOrThrow.mockResolvedValue({ id: 'q' });
    await expect(Q.update('u1', 'q', { title: 'n' })).resolves.toEqual({ id: 'q' });
    expect(P.quickReply.updateMany).toHaveBeenCalledWith({ where: { id: 'q', userId: 'u1' }, data: { title: 'n' } });
    P.quickReply.updateMany.mockResolvedValue({ count: 0 });
    expect(await code(Q.update('u1', 'q', { title: 'n' }))).toBe('QUICK_REPLY_NOT_FOUND');
  });
  it('remove is scoped to the owner and 404s otherwise', async () => {
    P.quickReply.deleteMany.mockResolvedValue({ count: 1 });
    await expect(Q.remove('u1', 'q')).resolves.toBeUndefined();
    expect(P.quickReply.deleteMany).toHaveBeenCalledWith({ where: { id: 'q', userId: 'u1' } });
    P.quickReply.deleteMany.mockResolvedValue({ count: 0 });
    expect(await code(Q.remove('u1', 'q'))).toBe('QUICK_REPLY_NOT_FOUND');
  });
});

describe('quickRepliesRouter handlers', () => {
  const find = (method: string, path: string) => {
    const layer: any = (quickRepliesRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle as (req: any, res: any, next: any) => Promise<void>;
  };
  it('registers the four routes', () => {
    const routes = (quickRepliesRouter as any).stack.map((l: any) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    expect(routes).toEqual(['get /', 'post /', 'patch /:id', 'delete /:id']);
  });
  it('GET lists for the authenticated user', async () => {
    P.quickReply.findMany.mockResolvedValue([1]);
    const res = mkRes(); await find('get', '/')(mk(), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].message).toBe('Quick replies fetched');
  });
  it('POST validates and trims the body, answers 201', async () => {
    P.quickReply.count.mockResolvedValue(0);
    P.quickReply.create.mockResolvedValue({ id: 'q' });
    const res = mkRes(); await find('post', '/')(mk({ body: { title: '  hi  ', body: ' text ' } }), res, jest.fn());
    expect(P.quickReply.create.mock.calls[0][0].data).toMatchObject({ title: 'hi', body: 'text' });
    expect(res.status).toHaveBeenCalledWith(201);
    for (const body of [{}, { title: '', body: 'x' }, { title: 'x'.repeat(61), body: 'x' }, { title: 'x', body: 'y'.repeat(501) }]) {
      const n = jest.fn(); await find('post', '/')(mk({ body }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
    }
  });
  it('PATCH needs at least one field', async () => {
    P.quickReply.updateMany.mockResolvedValue({ count: 1 });
    P.quickReply.findUniqueOrThrow.mockResolvedValue({ id: 'q' });
    const res = mkRes(); await find('patch', '/:id')(mk({ params: { id: 'q' }, body: { title: 'n' } }), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(200);
    const n = jest.fn(); await find('patch', '/:id')(mk({ params: { id: 'q' }, body: {} }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
    const n2 = jest.fn(); await find('patch', '/:id')(mk({ params: { id: '' }, body: { title: 'n' } }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
  });
  it('DELETE answers 200 and forwards not-found', async () => {
    P.quickReply.deleteMany.mockResolvedValue({ count: 1 });
    const res = mkRes(); await find('delete', '/:id')(mk({ params: { id: 'q' } }), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Quick reply deleted', data: null });
    P.quickReply.deleteMany.mockResolvedValue({ count: 0 });
    const n = jest.fn(); await find('delete', '/:id')(mk({ params: { id: 'q' } }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ code: 'QUICK_REPLY_NOT_FOUND' }));
  });
  it('unauthenticated requests are forwarded as 401', async () => {
    for (const [m, p] of [['get', '/'], ['post', '/'], ['patch', '/:id'], ['delete', '/:id']]) {
      const n = jest.fn();
      await find(m, p)(mk({ user: undefined, body: { title: 't', body: 'b' }, params: { id: 'q' } }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    }
  });
});
