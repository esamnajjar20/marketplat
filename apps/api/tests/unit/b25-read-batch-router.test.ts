/** Coverage batch 25: readBatchRouter allowlist, capture stub, timeouts, error mapping. */
jest.mock('../../src/shared/errors/errorResponse', () => ({ sendApiError: jest.fn() }));
import express from 'express';
import { createReadBatchHandler } from '../../src/shared/http/readBatchRouter';
import { sendApiError } from '../../src/shared/errors/errorResponse';

const sendErr = sendApiError as jest.Mock;
const mkRes = () => { const r: any = { setHeader: jest.fn(), status: jest.fn(() => r), json: jest.fn(() => r) }; return r; };
const call = async (router: any, requests: unknown) => {
  const res = mkRes();
  await Promise.resolve(createReadBatchHandler(router)({ body: { requests }, headers: {} } as any, res, jest.fn()));
  return res;
};
// Stub calls next() after responding (as the existing suite does): the production capture stub only resolves via next().
const fakeRouter = (handle: (req: any, res: any, next: any) => void) => ({ handle: (q: any, r: any, n: any) => { handle(q, r, n); if (r.writableEnded) n(); } } as any);
const responsesOf = (res: any) => res.json.mock.calls[0][0].data.responses;
beforeEach(() => { jest.clearAllMocks(); });

describe('envelope validation', () => {
  it.each([[undefined], [null], ['x'], [[]], [Array.from({ length: 9 }, (_, i) => ({ id: 'i' + i, url: '/home' }))]])('bad requests %# -> 400', async v => {
    await call(fakeRouter(jest.fn()), v);
    expect(sendErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, expect.anything(), expect.stringMatching(/1-8 GET/));
  });
  it('missing body is a 400 too', async () => {
    const res = mkRes();
    await Promise.resolve(createReadBatchHandler(fakeRouter(jest.fn()))({ headers: {} } as any, res, jest.fn()));
    expect(sendErr).toHaveBeenCalled();
  });
  it.each([
    ['null item', null, /Invalid batch item/], ['string item', 'x', /Invalid batch item/],
    ['params array', { id: 'a', url: '/home', params: [] }, /params must be an object/],
    ['params null', { id: 'a', url: '/home', params: null }, /params must be an object/],
    ['params string', { id: 'a', url: '/home', params: 's' }, /params must be an object/],
    ['no id', { url: '/home' }, /allowlisted/], ['empty id', { id: '', url: '/home' }, /allowlisted/], ['numeric id', { id: 1, url: '/home' }, /allowlisted/],
    ['no url', { id: 'a' }, /allowlisted/], ['numeric url', { id: 'a', url: 5 }, /allowlisted/],
  ])('%s rejected', async (_n, item, msg) => {
    await call(fakeRouter(jest.fn()), [item]);
    expect(sendErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, expect.anything(), expect.stringMatching(msg));
  });
  it('duplicate ids rejected', async () => {
    await call(fakeRouter(jest.fn()), [{ id: 'a', url: '/home' }, { id: 'a', url: '/ads' }]);
    expect(sendErr).toHaveBeenCalledWith(expect.anything(), expect.anything(), 400, expect.anything(), 'Batch item ids must be unique.');
  });
});

describe('path allowlist', () => {
  const rejected = [
    '', 'home', '//evil.com/home', '/home\\x', 'https://evil.com/home', '/auth/login', '/auth', '/batch', '/batch/x', '/admin', '/homepage', '/ads/../auth/me',
    '/ads/%2e%2e/auth', '/ads/%2E%2E/x', '/ads%2F..%2Fauth', '/%E0%A4%A', '/ads#frag', '/' + 'a'.repeat(2049), '/products/%5c..', '/ads/%5Cx',
    '/exports/products', '/users@evil.com', 'javascript:alert(1)',
  ];
  it.each(rejected)('rejects %j', async url => {
    const handle = jest.fn();
    await call(fakeRouter(handle), [{ id: 'a', url }]);
    expect(handle).not.toHaveBeenCalled();
    expect(sendErr).toHaveBeenCalled();
  });
  const accepted = ['/home', '/home/x', '/users/me', '/ads?x=1', '/categories', '/favorites', '/search/suggest', '/sellers/1', '/service-providers', '/service-categories', '/service-listings', '/service-requests', '/requests', '/appointments', '/service-reviews', '/conversations', '/blocked-users', '/notifications', '/saved-searches', '/stores', '/store-types', '/products', '/product-categories', '/collections', '/badges', '/activity', '/recommendations'];
  it.each(accepted)('accepts %s', async url => {
    const handle = jest.fn((_q, res) => res.status(200).json({ ok: 1 }));
    const res = await call(fakeRouter(handle), [{ id: 'a', url }]);
    expect(handle).toHaveBeenCalled();
    expect(sendErr).not.toHaveBeenCalled();
    expect(responsesOf(res).a.status).toBe(200);
  });
});

describe('sub-request construction', () => {
  it('child is a GET with url/query/body re-derived, not the envelope', async () => {
    let seen: any;
    const router = fakeRouter((q, res) => { seen = q; res.json({}); });
    const parent: any = { body: { requests: [{ id: 'a', url: '/ads?x=1&y=2', params: { z: 3, arr: ['p', 'q'], skip: undefined, nul: null } }] }, method: 'POST', headers: { authorization: 'Bearer t' } };
    await Promise.resolve(createReadBatchHandler(router)(parent, mkRes(), jest.fn()));
    expect(seen.method).toBe('GET');
    expect(seen.body).toEqual({});
    expect(seen.baseUrl).toBe('');
    expect(seen.url).toBe('/ads?x=1&y=2&z=3&arr=p&arr=q');
    expect(seen.originalUrl).toBe(seen.url);
    expect(seen.path).toBe('/ads');
    expect(seen.query).toEqual({ x: '1', y: '2', z: '3', arr: 'q' });
    expect(seen.headers.authorization).toBe('Bearer t');
    expect(parent.method).toBe('POST');
  });
  it('no query string -> empty query; empty params leave the url untouched', async () => {
    let seen: any;
    await call(fakeRouter((q, res) => { seen = q; res.json({}); }), [{ id: 'a', url: '/ads', params: {} }]);
    expect(seen.url).toBe('/ads'); expect(seen.query).toEqual({});
  });
  it('params override an existing key of the same name', async () => {
    let seen: any;
    await call(fakeRouter((q, res) => { seen = q; res.json({}); }), [{ id: 'a', url: '/ads?page=1', params: { page: 2 } }]);
    expect(seen.query.page).toBe('2');
  });
});

describe('captured response stub', () => {
  const run = async (fn: (res: any) => void) => responsesOf(await call(fakeRouter((_q, res) => fn(res)), [{ id: 'a', url: '/home' }])).a;
  it('json captures status, body, lower-cased headers', async () => {
    const r = await run(res => { res.status(201); res.setHeader('X-Foo', 'bar'); res.type('application/json'); res.json({ a: 1 }); });
    expect(r).toEqual({ status: 201, body: { a: 1 }, headers: { 'x-foo': 'bar', 'content-type': 'application/json' } });
  });
  it('send captures a body', async () => { expect((await run(res => res.send('text'))).body).toBe('text'); });
  it('end with a value captures it; end without keeps previous body', async () => {
    expect((await run(res => res.end('bye'))).body).toBe('bye');
    expect((await run(res => { res.json({ k: 1 }); res.end(); })).body).toEqual({ k: 1 });
    expect((await run(res => res.end())).body).toBeUndefined();
  });
  it('getHeader / removeHeader work and flags flip after finishing', async () => {
    let flags: any, got: any, removed: any;
    await run(res => {
      res.setHeader('A', ['1', '2']); got = res.getHeader('a'); res.removeHeader('A'); removed = res.getHeader('A');
      expect(res.headersSent).toBe(false); expect(res.writableEnded).toBe(false); expect(res.locals).toEqual({});
      res.json({}); flags = [res.headersSent, res.writableEnded, res.statusCode];
    });
    expect(got).toEqual(['1', '2']); expect(removed).toBeUndefined(); expect(flags).toEqual([true, true, 200]);
  });
  it('sets X-App-Batch-Size and wraps in the success envelope', async () => {
    const res = await call(fakeRouter((_q, r) => r.json({})), [{ id: 'a', url: '/home' }, { id: 'b', url: '/ads' }]);
    expect(res.setHeader).toHaveBeenCalledWith('X-App-Batch-Size', '2');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message: 'Read batch completed' });
  });
});

describe('failure mapping', () => {
  const one = async (handle: (q: any, r: any, n: any) => void) => responsesOf(await call(fakeRouter(handle), [{ id: 'a', url: '/home' }])).a;
  it('router never responds -> falls through to next() with no response -> 500 generic', async () => {
    expect(await one((_q, _r, next) => next())).toEqual({ status: 500, error: 'Batched request failed.' });
  });
  it.each([[401, 'Unauthorized'], [403, 'Forbidden'], [404, 'Nope'], [499, 'edge']])('next(err %i) keeps the client error and message', async (code, message) => {
    expect(await one((_q, _r, next) => next({ statusCode: code, message }))).toEqual({ status: code, error: message });
  });
  it('4xx without message gets a default', async () => {
    expect(await one((_q, _r, next) => next({ statusCode: 400 }))).toEqual({ status: 400, error: 'Request failed.' });
  });
  it.each([[500], [503], [599]])('%i hides the internals', async code => {
    expect(await one((_q, _r, next) => next({ statusCode: code, message: 'db password leaked' }))).toEqual({ status: code, error: 'Batched request failed.' });
  });
  it.each([[200], [301], [600], ['x']])('odd statusCode %j -> 500', async code => {
    expect((await one((_q, _r, next) => next({ statusCode: code, message: 'm' }))).status).toBe(500);
  });
  it('plain Error / string rejections -> 500', async () => {
    expect((await one((_q, _r, next) => next(new Error('boom')))).status).toBe(500);
    expect((await one((_q, _r, next) => next('str'))).status).toBe(500);
  });
  it('one failing item does not affect the others', async () => {
    const router = fakeRouter((q, res, next) => (q.url.startsWith('/ads') ? next({ statusCode: 404, message: 'gone' }) : res.json({ ok: 1 })));
    const r = responsesOf(await call(router, [{ id: 'a', url: '/ads' }, { id: 'b', url: '/home' }]));
    expect(r.a).toEqual({ status: 404, error: 'gone' }); expect(r.b.status).toBe(200);
  });
});

describe('item timeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('a hanging route yields a 504 after 800ms; a late response is ignored', async () => {
    let late: any;
    const p = call(fakeRouter((_q, res) => { late = res; }), [{ id: 'a', url: '/home' }]);
    await jest.advanceTimersByTimeAsync(799);
    expect(sendErr).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2);
    const res = await p;
    expect(responsesOf(res).a).toEqual({ status: 504, body: null, headers: { 'content-type': 'application/json' } });
    expect(() => late.json({})).not.toThrow();
  });
  it('a fast response cancels the timer; later next(err) is ignored', async () => {
    let nextFn: any;
    const p = call(fakeRouter((_q, res, next) => { res.json({ ok: 1 }); nextFn = next; }), [{ id: 'a', url: '/home' }]);
    const res = await p;
    nextFn(new Error('late'));
    await jest.advanceTimersByTimeAsync(2000);
    expect(responsesOf(res).a.status).toBe(200);
  });
});

