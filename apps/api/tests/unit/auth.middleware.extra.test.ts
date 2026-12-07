const pipe = { get: jest.fn(), exists: jest.fn(), exec: jest.fn() };
jest.mock('../../src/config/redis', () => ({ sessionRedis: { pipeline: () => pipe } }));
jest.mock('../../src/shared/auth/jwt', () => ({ verifyAccessToken: jest.fn() }));
jest.mock('../../src/shared/auth/tokenStore', () => ({
  tokenStore: { updateSessionLastSeen: jest.fn() },
  getBlacklistKey: (t: string) => `bl:${t}`,
  rememberBlacklistL1: jest.fn(),
  getSessionMetadataKey: (u: string, s: string) => `sm:${u}:${s}`,
}));
jest.mock('../../src/shared/cache/userCache', () => ({
  userCache: { invalidate: jest.fn(), getOrFetch: jest.fn(), peek: jest.fn() },
  getUserCacheKey: (u: string) => `uc:${u}`,
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import {
  authenticate,
  optionalAuthenticate,
  optionalAuthenticateWithUserLookup,
  getBearerToken,
} from '../../src/middlewares/auth.middleware';
import { verifyAccessToken } from '../../src/shared/auth/jwt';
import { tokenStore, rememberBlacklistL1 } from '../../src/shared/auth/tokenStore';
import { userCache } from '../../src/shared/cache/userCache';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { UnauthorizedError } from '../../src/shared/errors/UnauthorizedError';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';

const verify = verifyAccessToken as jest.Mock;
const peek = userCache.peek as jest.Mock;
const fetchUser = userCache.getOrFetch as jest.Mock;
const invalidate = userCache.invalidate as jest.Mock;
const lastSeen = tokenStore.updateSessionLastSeen as jest.Mock;

const payload = { userId: 'u1', sessionId: 's1', jti: 'j1', role: 'USER' };
const goodUser = { isActive: true, role: 'SELLER', needsProfileCompletion: false };

function mkReq(over: any = {}): any {
  return { headers: { authorization: 'Bearer tok' }, baseUrl: '/api', path: '/products', method: 'GET', ...over };
}
function run(fn: any, req: any) {
  const next = jest.fn();
  return fn(req, {}, next).then(() => next);
}
function pipeResults(bl: any = null, uc: any = null, ex: any = 1) {
  pipe.exec.mockResolvedValue([[null, bl], [null, uc], [null, ex]]);
}

beforeEach(() => {
  jest.clearAllMocks();
  verify.mockReturnValue(payload);
  pipeResults(null, JSON.stringify(goodUser), 1);
  lastSeen.mockResolvedValue(undefined);
  fetchUser.mockResolvedValue(goodUser);
});

describe('authenticate', () => {
  it.each([
    [undefined],
    ['Basic abc'],
    ['bearer tok'],
    ['Bearer'],
    ['Bearer    '],
  ])('rejects header %p with No token provided', async h => {
    const req = mkReq({ headers: h === undefined ? {} : { authorization: h } });
    const next = await run(authenticate, req);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect(err.message).toBe('No token provided');
  });

  it('maps verify errors to Invalid or expired token', async () => {
    verify.mockImplementation(() => { throw new Error('jwt expired'); });
    const next = await run(authenticate, mkReq());
    expect(next.mock.calls[0][0]).toBeInstanceOf(UnauthorizedError);
    expect(next.mock.calls[0][0].message).toBe('Invalid or expired token');
  });

  it.each([
    [{ sessionId: 's', jti: 'j' }],
    [{ userId: 'u', jti: 'j' }],
    [{ userId: 'u', sessionId: 's' }],
  ])('rejects payload missing claims %p', async p => {
    verify.mockReturnValue(p);
    const next = await run(authenticate, mkReq());
    expect(next.mock.calls[0][0].message).toBe('Invalid or expired token');
    expect(pipe.exec).not.toHaveBeenCalled();
  });

  it('trims the token before verifying', async () => {
    await run(authenticate, mkReq({ headers: { authorization: 'Bearer   tok  ' } }));
    expect(verify).toHaveBeenCalledWith('tok');
  });

  it('succeeds with cached user, merges role and calls next() with no args', async () => {
    const req = mkReq();
    const next = await run(authenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({ ...payload, role: 'SELLER', needsProfileCompletion: false });
    expect(rememberBlacklistL1).toHaveBeenCalledWith('tok', false);
    expect(lastSeen).toHaveBeenCalledWith('u1', 's1');
    expect(fetchUser).not.toHaveBeenCalled();
  });

  it('queries blacklist, user cache and session keys', async () => {
    await run(authenticate, mkReq());
    expect(pipe.get).toHaveBeenCalledWith('bl:tok');
    expect(pipe.get).toHaveBeenCalledWith('uc:u1');
    expect(pipe.exists).toHaveBeenCalledWith('sm:u1:s1');
  });

  it('reports background failure when last-seen update rejects, still calls next', async () => {
    lastSeen.mockRejectedValue(new Error('redis down'));
    const next = await run(authenticate, mkReq());
    await new Promise(r => setImmediate(r));
    expect(next).toHaveBeenCalledWith();
    expect(reportBackgroundFailure).toHaveBeenCalledWith(
      'apps/api/src/middlewares/auth.middleware.ts',
      expect.any(Error)
    );
  });

  describe('redis failures', () => {
    const expectUnavailable = (next: jest.Mock) => {
      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(UnauthorizedError);
      expect(err.message).toBe('Authentication service unavailable');
      expect(err.code).toBe('AUTH_SERVICE_UNAVAILABLE');
    };
    it('exec rejects', async () => {
      pipe.exec.mockRejectedValue(new Error('conn'));
      expectUnavailable(await run(authenticate, mkReq()));
    });
    it('a command inside the pipeline errors', async () => {
      pipe.exec.mockResolvedValue([[null, null], [new Error('x'), null], [null, 1]]);
      expectUnavailable(await run(authenticate, mkReq()));
    });
    it('null results', async () => {
      pipe.exec.mockResolvedValue(null);
      expectUnavailable(await run(authenticate, mkReq()));
    });
    it('wrong result length', async () => {
      pipe.exec.mockResolvedValue([[null, null]]);
      expectUnavailable(await run(authenticate, mkReq()));
    });
  });

  it('rejects blacklisted token and remembers it in L1', async () => {
    pipeResults('1', JSON.stringify(goodUser), 1);
    const next = await run(authenticate, mkReq());
    expect(next.mock.calls[0][0].message).toBe('Token has been revoked');
    expect(rememberBlacklistL1).toHaveBeenCalledWith('tok', true);
  });

  it('empty-string blacklist value still counts as revoked (not null)', async () => {
    pipeResults('', JSON.stringify(goodUser), 1);
    const next = await run(authenticate, mkReq());
    expect(next.mock.calls[0][0].message).toBe('Token has been revoked');
  });

  it.each([[0], [2], ['abc'], [null]])('rejects when session exists=%p', async ex => {
    pipeResults(null, JSON.stringify(goodUser), ex);
    const next = await run(authenticate, mkReq());
    const err = next.mock.calls[0][0];
    expect(err.message).toBe('Session has been revoked or expired');
    expect(err.code).toBe('SESSION_EXPIRED');
  });

  describe('user resolution', () => {
    it('falls back to getOrFetch when user cache is empty', async () => {
      pipeResults(null, null, 1);
      const req = mkReq();
      const next = await run(authenticate, req);
      expect(fetchUser).toHaveBeenCalledWith('u1');
      expect(next).toHaveBeenCalledWith();
      expect(req.user.role).toBe('SELLER');
    });
    it('treats corrupt cached JSON as a miss', async () => {
      pipeResults(null, '{not json', 1);
      const next = await run(authenticate, mkReq());
      expect(fetchUser).toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
    });
    it('evicts legacy cache entry lacking needsProfileCompletion and refetches', async () => {
      pipeResults(null, JSON.stringify({ isActive: true, role: 'USER' }), 1);
      await run(authenticate, mkReq());
      expect(invalidate).toHaveBeenCalledWith('u1');
      expect(fetchUser).toHaveBeenCalledTimes(1);
    });
    it('refetches again when fetched user is still legacy, then fails closed', async () => {
      pipeResults(null, null, 1);
      fetchUser.mockResolvedValue({ isActive: true, role: 'USER' });
      const next = await run(authenticate, mkReq());
      expect(invalidate).toHaveBeenCalledWith('u1');
      expect(fetchUser).toHaveBeenCalledTimes(2);
      const err = next.mock.calls[0][0];
      expect(err.message).toBe('Account state is temporarily unavailable');
      expect(err.code).toBe('ACCOUNT_STATE_UNAVAILABLE');
    });
    it('recovers when second fetch returns a modern user', async () => {
      pipeResults(null, null, 1);
      fetchUser
        .mockResolvedValueOnce({ isActive: true, role: 'USER' })
        .mockResolvedValueOnce(goodUser);
      const next = await run(authenticate, mkReq());
      expect(next).toHaveBeenCalledWith();
    });
    it('rejects missing user', async () => {
      pipeResults(null, null, 1);
      fetchUser.mockResolvedValue(null);
      const next = await run(authenticate, mkReq());
      expect(next.mock.calls[0][0].message).toBe('Account is deactivated or not found');
    });
    it('rejects inactive user', async () => {
      pipeResults(null, JSON.stringify({ ...goodUser, isActive: false }), 1);
      const next = await run(authenticate, mkReq());
      expect(next.mock.calls[0][0].message).toBe('Account is deactivated or not found');
      expect(lastSeen).not.toHaveBeenCalled();
    });
    it('non-auth errors from getOrFetch become Invalid or expired token', async () => {
      pipeResults(null, null, 1);
      fetchUser.mockRejectedValue(new Error('db'));
      const next = await run(authenticate, mkReq());
      expect(next.mock.calls[0][0]).toBeInstanceOf(UnauthorizedError);
      expect(next.mock.calls[0][0].message).toBe('Invalid or expired token');
    });
  });

  describe('profile completion gate', () => {
    const incomplete = { isActive: true, role: 'USER', needsProfileCompletion: true };
    beforeEach(() => pipeResults(null, JSON.stringify(incomplete), 1));

    it.each([
      ['GET', '/users/me'],
      ['PATCH', '/users/me'],
      ['DELETE', '/users/me'],
      ['patch', '/users/me'],
      ['GET', '/users/me/bootstrap'],
      ['POST', '/users/me/delete-confirmed'],
      ['POST', '/users/me/password'],
      ['POST', '/auth/logout'],
      ['POST', '/auth/logout-all'],
      ['GET', '/auth/sessions'],
      ['DELETE', '/auth/sessions/abc123'],
      ['POST', '/auth/resend-verification'],
      ['POST', '/auth/mobile/google/delete/start'],
    ])('allows %s %s', async (method, path) => {
      const req = mkReq({ method, baseUrl: '/api/v1', path });
      const next = await run(authenticate, req);
      expect(next).toHaveBeenCalledWith();
      expect(req.user.needsProfileCompletion).toBe(true);
    });

    it.each([
      ['POST', '/users/me'],
      ['PUT', '/users/me'],
      ['POST', '/users/me/bootstrap'],
      ['GET', '/users/me/password'],
      ['GET', '/auth/logout'],
      ['POST', '/auth/sessions'],
      ['DELETE', '/auth/sessions'],
      ['DELETE', '/auth/sessions/a/b'],
      ['GET', '/auth/resend-verification'],
      ['GET', '/products'],
      ['POST', '/orders'],
      ['POST', '/products'],
    ])('blocks %s %s with PROFILE_COMPLETION_REQUIRED', async (method, path) => {
      const req = mkReq({ method, baseUrl: '/api/v1', path });
      const next = await run(authenticate, req);
      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(ForbiddenError);
      expect(err.code).toBe('PROFILE_COMPLETION_REQUIRED');
      expect(lastSeen).not.toHaveBeenCalled();
    });

    it('collapses duplicate slashes in the path', async () => {
      const next = await run(authenticate, mkReq({ method: 'GET', baseUrl: '/api//', path: '//users/me' }));
      expect(next).toHaveBeenCalledWith();
    });

    it('defaults a missing method to GET and missing baseUrl to empty', async () => {
      const req = mkReq({ method: undefined, baseUrl: undefined, path: '/users/me' });
      const next = await run(authenticate, req);
      expect(next).toHaveBeenCalledWith();
    });

    it('missing path and baseUrl are not exempt', async () => {
      const next = await run(authenticate, mkReq({ baseUrl: undefined, path: undefined }));
      expect(next.mock.calls[0][0]).toBeInstanceOf(ForbiddenError);
    });

    it('completed users are never gated', async () => {
      pipeResults(null, JSON.stringify(goodUser), 1);
      const next = await run(authenticate, mkReq({ method: 'POST', path: '/orders' }));
      expect(next).toHaveBeenCalledWith();
    });
  });
});

describe('optionalAuthenticate', () => {
  function pipe2(bl: any = null, ex: any = 1) {
    pipe.exec.mockResolvedValue([[null, bl], [null, ex]]);
  }
  beforeEach(() => {
    pipe2();
    peek.mockReturnValue(goodUser);
  });

  it('continues anonymously with no header', async () => {
    const req = mkReq({ headers: {} });
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
    expect(verify).not.toHaveBeenCalled();
  });
  it('continues anonymously with a non-bearer header', async () => {
    const req = mkReq({ headers: { authorization: 'Basic x' } });
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
  it('attaches user for a valid session and warm local cache', async () => {
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({ ...payload, role: 'SELLER', needsProfileCompletion: false });
    expect(rememberBlacklistL1).toHaveBeenCalledWith('tok', false);
  });
  it('anonymous when verify throws', async () => {
    verify.mockImplementation(() => { throw new Error('bad'); });
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
  it('anonymous when claims missing', async () => {
    verify.mockReturnValue({ userId: 'u' });
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
    expect(pipe.exec).not.toHaveBeenCalled();
  });
  it.each([
    ['exec returns null', null],
    ['pipeline command error', [[new Error('x'), null], [null, 1]]],
    ['wrong length', [[null, null]]],
  ])('anonymous when %s', async (_n, res) => {
    pipe.exec.mockResolvedValue(res);
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
  it('anonymous when exec rejects', async () => {
    pipe.exec.mockRejectedValue(new Error('down'));
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
  it('blacklisted: anonymous and remembers in L1', async () => {
    pipe2('1', 1);
    const req = mkReq();
    await run(optionalAuthenticate, req);
    expect(req.user).toBeUndefined();
    expect(rememberBlacklistL1).toHaveBeenCalledWith('tok', true);
  });
  it('no session: anonymous and does not mark blacklist', async () => {
    pipe2(null, 0);
    const req = mkReq();
    await run(optionalAuthenticate, req);
    expect(req.user).toBeUndefined();
    expect(rememberBlacklistL1).not.toHaveBeenCalled();
  });
  it.each([
    ['cold cache', undefined],
    ['inactive', { ...goodUser, isActive: false }],
    ['needs completion', { ...goodUser, needsProfileCompletion: true }],
    ['legacy flag', { isActive: true, role: 'USER' }],
  ])('anonymous when local user is %s', async (_n, u) => {
    peek.mockReturnValue(u);
    const req = mkReq();
    const next = await run(optionalAuthenticate, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
    expect(fetchUser).not.toHaveBeenCalled();
  });
});

describe('optionalAuthenticateWithUserLookup', () => {
  it('skips straight to next without a bearer header', async () => {
    const req = mkReq({ headers: {} });
    const next = await run(optionalAuthenticateWithUserLookup, req);
    expect(next).toHaveBeenCalledWith();
    expect(verify).not.toHaveBeenCalled();
  });
  it('keeps req.user on success', async () => {
    const req = mkReq();
    const next = await run(optionalAuthenticateWithUserLookup, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user.userId).toBe('u1');
  });
  it('clears req.user and continues anonymously when authenticate fails', async () => {
    verify.mockImplementation(() => { throw new Error('bad'); });
    const req = mkReq({ user: { stale: true } });
    const next = await run(optionalAuthenticateWithUserLookup, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
  it('a throwing next() still ends anonymously without crashing', async () => {
    const req = mkReq();
    const next = jest.fn().mockImplementationOnce(() => { throw new Error('boom'); });
    await optionalAuthenticateWithUserLookup(req, {} as any, next);
    expect(req.user).toBeUndefined();
    expect(next).toHaveBeenCalled();
  });
  it('profile-incomplete users are treated as anonymous', async () => {
    pipeResults(null, JSON.stringify({ ...goodUser, needsProfileCompletion: true }), 1);
    const req = mkReq({ method: 'GET', path: '/products' });
    const next = await run(optionalAuthenticateWithUserLookup, req);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
});

describe('getBearerToken', () => {
  it.each([
    [{ authorization: 'Bearer abc' }, 'abc'],
    [{ authorization: 'Bearer   abc  ' }, 'abc'],
    [{ authorization: 'Bearer ' }, undefined],
    [{ authorization: 'Bearer    ' }, undefined],
    [{ authorization: 'bearer abc' }, undefined],
    [{ authorization: 'Token abc' }, undefined],
    [{ authorization: '' }, undefined],
    [{}, undefined],
  ])('%p -> %p', (headers, expected) => {
    expect(getBearerToken({ headers } as any)).toBe(expected);
  });
});
