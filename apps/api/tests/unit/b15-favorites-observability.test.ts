jest.mock('../../src/modules/engagement/favorites/favorites.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/platform/observability/observability.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/engagement/favorites/favorites.service', () => ({ favoritesService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/shared/http/getClientIp', () => ({ getClientIp: jest.fn(() => '1.2.3.4') }));

import { favoritesController as fc } from '../../src/modules/engagement/favorites/favorites.controller';
import { favoritesService as fs } from '../../src/modules/engagement/favorites/favorites.service';
import { observabilityController as oc, sanitizeClientErrorContext as ctx, sanitizeDiagnosticText as txt, sanitizeClientUrl as url } from '../../src/modules/platform/observability/observability.controller';
import { requireUser } from '../../src/shared/auth/requireUser';
import { logger } from '../../src/shared/observability/logger';
import { mkRes } from './_ctrl-helper';

const mkReq = (o: any = {}) => ({ body: {}, params: {}, query: {}, headers: {}, ...o }) as any;
const f = (k: string) => (fs as any)[k] as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReset().mockReturnValue({ userId: 'u1' });
  for (const k of ['setFavoriteState', 'toggleFavorite', 'setFavoriteEntityState', 'toggleFavoriteEntity', 'getMyFavorites', 'isFavorited', 'isFavoritedEntity']) f(k).mockReset();
});

describe('favoritesController', () => {
  const ent = { params: { entityType: 'STORE', entityId: 'e1' } };
  it.each([['setFavoriteState', { adId: 'a1' }], ['setFavoriteEntityState', ent.params]])('%s rejects non-boolean favorited with 400', async (h, params) => {
    for (const bad of [undefined, 'true', 1, null]) {
      const res = mkRes(); const next = jest.fn();
      await (fc as any)[h](mkReq({ params, body: { favorited: bad } }), res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, message: 'favorited must be a boolean.' });
    }
    expect(f('setFavoriteState')).not.toHaveBeenCalled();
    expect(f('setFavoriteEntityState')).not.toHaveBeenCalled();
  });
  it('setFavoriteState with a missing body gives 400', async () => {
    const res = mkRes(); await fc.setFavoriteState(mkReq({ params: { adId: 'a1' }, body: undefined }), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
  });
  it.each([[true], [false]])('setFavoriteState(%s) delegates', async v => {
    f('setFavoriteState').mockResolvedValue({ favorited: v });
    const res = mkRes();
    await fc.setFavoriteState(mkReq({ params: { adId: 'a1' }, body: { favorited: v } }), res, jest.fn());
    expect(f('setFavoriteState')).toHaveBeenCalledWith('u1', 'a1', v);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Favorite state saved' }));
  });
  it.each([[true], [false]])('setFavoriteEntityState(%s) delegates', async v => {
    f('setFavoriteEntityState').mockResolvedValue({});
    const res = mkRes();
    await fc.setFavoriteEntityState(mkReq({ ...ent, body: { favorited: v } }), res, jest.fn());
    expect(f('setFavoriteEntityState')).toHaveBeenCalledWith('u1', 'STORE', 'e1', v);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Favorite state saved' }));
  });
  it.each([['added', 'Ad saved to favorites'], ['removed', 'Ad removed from favorites']])('toggleFavorite %s -> %s', async (action, msg) => {
    f('toggleFavorite').mockResolvedValue({ action });
    const res = mkRes();
    await fc.toggleFavorite(mkReq({ params: { adId: 'a1' } }), res, jest.fn());
    expect(f('toggleFavorite')).toHaveBeenCalledWith('u1', 'a1');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it.each([['added', 'Added to favorites'], ['removed', 'Removed from favorites']])('toggleFavoriteEntity %s -> %s', async (action, msg) => {
    f('toggleFavoriteEntity').mockResolvedValue({ action });
    const res = mkRes();
    await fc.toggleFavoriteEntity(mkReq(ent), res, jest.fn());
    expect(f('toggleFavoriteEntity')).toHaveBeenCalledWith('u1', 'STORE', 'e1');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it('getMyFavorites returns pagination', async () => {
    f('getMyFavorites').mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes();
    await fc.getMyFavorites(mkReq({ query: { page: 1 } }), res, jest.fn());
    expect(f('getMyFavorites')).toHaveBeenCalledWith('u1', { page: 1 });
    expect(JSON.stringify(res.json.mock.calls[0][0])).toContain('"total":1');
  });
  it.each([[true], [false]])('checkFavorited -> isFavorited %s', async v => {
    f('isFavorited').mockResolvedValue(v);
    const res = mkRes();
    await fc.checkFavorited(mkReq({ params: { adId: 'a1' } }), res, jest.fn());
    expect(f('isFavorited')).toHaveBeenCalledWith('u1', 'a1');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { isFavorited: v } }));
  });
  it.each([[true], [false]])('checkFavoritedEntity -> isFavorited %s', async v => {
    f('isFavoritedEntity').mockResolvedValue(v);
    const res = mkRes();
    await fc.checkFavoritedEntity(mkReq(ent), res, jest.fn());
    expect(f('isFavoritedEntity')).toHaveBeenCalledWith('u1', 'STORE', 'e1');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { isFavorited: v } }));
  });
  const all: [string, string, any][] = [
    ['setFavoriteState', 'setFavoriteState', { params: { adId: 'a' }, body: { favorited: true } }],
    ['toggleFavorite', 'toggleFavorite', { params: { adId: 'a' } }],
    ['setFavoriteEntityState', 'setFavoriteEntityState', { ...ent, body: { favorited: true } }],
    ['toggleFavoriteEntity', 'toggleFavoriteEntity', ent],
    ['getMyFavorites', 'getMyFavorites', {}],
    ['checkFavorited', 'isFavorited', { params: { adId: 'a' } }],
    ['checkFavoritedEntity', 'isFavoritedEntity', ent],
  ];
  it.each(all)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('e'); f(fn).mockRejectedValue(err);
    const next = jest.fn(); await (fc as any)[h](mkReq(req), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each(all)('%s forwards auth failure', async (h, fn, req) => {
    const err = new Error('a'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); await (fc as any)[h](mkReq(req), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
    expect(f(fn)).not.toHaveBeenCalled();
  });
});

describe('observabilityController.clientError', () => {
  const call = async (body: any) => {
    const res = mkRes(); const next = jest.fn();
    await oc.clientError(mkReq({ body }), res, next);
    return { res, next, log: (logger.error as jest.Mock).mock.calls[0] };
  };
  it('logs a minimal report and answers 202', async () => {
    const { res, log } = await call({ message: 'boom' });
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Client error recorded' }));
    expect(log[0]).toBe('client_error');
    expect(log[1].err.message).toBe('boom');
    expect(log[1].clientContext).toBeUndefined();
    expect(log[1].service).toBe('marketplace-frontend');
    expect(log[1].ip).toBe('1.2.3.4');
    expect(typeof log[1].receivedAt).toBe('string');
  });
  it('sets name, stack, context, url, ua, timestamp, service', async () => {
    const { log } = await call({
      message: 'x', name: 'TypeError', stack: 'at a?token=abc', context: { password: 'p', ok: 1 },
      url: 'https://a.test/p?token=1#h', userAgent: 'UA', timestamp: 't', service: 'svc',
    });
    expect(log[1].err.name).toBe('TypeError');
    expect(log[1].err.stack).toBe('at a?token=[redacted]');
    expect(log[1].clientContext).toEqual({ password: '[redacted]', ok: 1 });
    expect(log[1].clientUrl).toBe('https://a.test/p');
    expect(log[1].clientUserAgent).toBe('UA');
    expect(log[1].clientTimestamp).toBe('t');
    expect(log[1].service).toBe('svc');
  });
  it('truncates long names and redacts bearer tokens in the message', async () => {
    const { log } = await call({ message: 'Bearer abc.def failed', name: 'N'.repeat(300) });
    expect(log[1].err.name).toHaveLength(200);
    expect(log[1].err.message).toBe('Bearer [redacted] failed');
  });
  it('forwards a validation failure to next', async () => {
    const { clientErrorSchema } = require('../../src/modules/platform/observability/observability.validation');
    const err = new Error('invalid'); clientErrorSchema.parse.mockImplementationOnce(() => { throw err; });
    const res = mkRes(); const next = jest.fn();
    await oc.clientError(mkReq(), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('sanitizers (extra branches)', () => {
  it('ctx: primitives, null, and unsupported types', () => {
    expect(ctx(5)).toBe(5); expect(ctx(true)).toBe(true); expect(ctx(null)).toBeNull();
    expect(ctx(undefined)).toBe('undefined');
    expect(ctx(Symbol('s'))).toBe('Symbol(s)');
    expect(ctx(10n)).toBe('10');
    expect(ctx('x'.repeat(3000))).toHaveLength(2000);
  });
  it('ctx: redacts sensitive keys, case-insensitively, including api-key variants', () => {
    const r: any = ctx({ API_KEY: 1, apiKey: 2, 'api-key': 3, Cookie: 4, sessionId: 5, creds: 6, credential: 7, accessToken: 8, refresh: 9, safe: 10 });
    for (const k of ['API_KEY', 'apiKey', 'api-key', 'Cookie', 'sessionId', 'credential', 'accessToken', 'refresh']) expect(r[k]).toBe('[redacted]');
    expect(r.safe).toBe(10);
    expect(r.creds).toBe(6);
  });
  it('ctx: truncates at depth 5, arrays at 50, objects at 100 keys', () => {
    expect(ctx({}, 5)).toBe('[truncated]');
    expect((ctx(Array.from({ length: 80 }, (_, i) => i)) as any[]).length).toBe(50);
    const big: any = {}; for (let i = 0; i < 150; i++) big['k' + i] = i;
    expect(Object.keys(ctx(big) as any).length).toBe(100);
  });
  it('text: undefined passthrough, bearer and query secrets', () => {
    expect(txt(undefined, 10)).toBeUndefined();
    expect(txt('Authorization: Bearer abc123==', 100)).toBe('Authorization: Bearer [redacted]');
    expect(txt('?access_token=a&x=1&password=pw', 100)).toBe('?access_token=[redacted]&x=1&password=[redacted]');
    expect(txt('secret=abc def', 100)).toBe('secret=[redacted] def');
    expect(txt('abcdef', 3)).toBe('abc');
  });
  it('url: empty, strips credentials/query/hash, and tolerates relative urls', () => {
    expect(url(undefined)).toBeUndefined();
    expect(url('')).toBe('');
    expect(url('https://u:p@a.test/x?y=1#z')).toBe('https://a.test/x');
    expect(url('/rel/path?token=1#h')).toBe('/rel/path');
    expect(url('not a url#frag')).toBe('not a url');
  });
});
