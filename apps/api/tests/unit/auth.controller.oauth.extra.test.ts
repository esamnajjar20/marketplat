import crypto from 'crypto';
import { authController } from '../../src/modules/identity/auth/auth.controller';
import { authService } from '../../src/modules/identity/auth/auth.service';
import { usersService } from '../../src/modules/identity/users/users.service';
import { requireUser } from '../../src/shared/auth/requireUser';
import * as cookies from '../../src/shared/auth/authCookies';
import { sessionRedis as redis } from '../../src/config/redis';
import { getClientIp } from '../../src/shared/http/getClientIp';
import { env } from '../../src/config/env';
import { AppError } from '../../src/shared/errors/AppError';
import { UnauthorizedError } from '../../src/shared/errors/UnauthorizedError';
import { mockRequest, mockResponse, mockNext as mkNext } from '../helpers/httpMocks.helper';
const mockNext = (): jest.Mock => mkNext() as unknown as jest.Mock;

jest.mock('../../src/modules/identity/auth/auth.service');
jest.mock('../../src/modules/identity/users/users.service');
jest.mock('../../src/shared/auth/requireUser');
jest.mock('../../src/shared/auth/authCookies');
jest.mock('../../src/shared/auth/jwt');
jest.mock('../../src/shared/http/getClientIp', () => ({ getClientIp: jest.fn() }));

const svc = authService as jest.Mocked<any>;
const users = usersService as jest.Mocked<any>;
const ck = cookies as jest.Mocked<any>;
const rd: any = {
  set: jest.spyOn(redis as any, 'set'),
  del: jest.spyOn(redis as any, 'del'),
  eval: jest.spyOn(redis as any, 'eval'),
};
const base = `${env.frontendUrl}${env.frontendUrl.endsWith('/') ? '' : '/'}`;
const profile = { email: 'g@x.com', googleId: 'gid', name: 'G' };

const login = { tokens: { accessToken: 'a', refreshToken: 'r', expiresIn: 900 }, user: { id: 'u1', needsProfileCompletion: false } };

function call(purpose: any, opts: { profile?: any; mobile?: any; cookies?: any } = {}) {
  ck.getOAuthPurpose.mockReturnValue(purpose);
  ck.getRefreshTokenFromCookie.mockReturnValue(opts.cookies?.refresh);
  const req: any = mockRequest({ headers: { 'user-agent': 'UA' } });
  req.googleProfile = 'profile' in opts ? opts.profile : profile;
  const res: any = mockResponse();
  res.locals = { mobileOAuth: opts.mobile };
  return authController.googleCallback(req, res).then(() => res);
}
const redirectOf = (res: any) => res.redirect.mock.calls[0][0] as string;

beforeEach(() => {
  jest.resetAllMocks();
  (getClientIp as jest.Mock).mockReturnValue('9.9.9.9');
  rd.set.mockResolvedValue('OK');
  rd.del.mockResolvedValue(1);
  ck.setCsrfCookie.mockReturnValue('csrf');
  svc.loginWithGoogle.mockResolvedValue(login);
});

describe('googleCallback: purposes', () => {
  it('always clears the purpose cookie first', async () => {
    const res = await call(undefined);
    expect(ck.clearOAuthPurpose).toHaveBeenCalledWith(res);
  });
  it('default sign-in: sets session cookies and goes to the frontend root', async () => {
    const res = await call(undefined);
    expect(svc.loginWithGoogle).toHaveBeenCalledWith(profile, '9.9.9.9', 'UA');
    expect(ck.setRefreshTokenCookie).toHaveBeenCalledWith(res, 'r');
    expect(redirectOf(res)).toBe(base);
  });
  it('new Google signup is sent to complete-profile', async () => {
    svc.loginWithGoogle.mockResolvedValue({ ...login, user: { id: 'u', needsProfileCompletion: true } });
    expect(redirectOf(await call(undefined))).toBe(`${base}complete-profile`);
  });
  it('missing user-agent falls back to "unknown"', async () => {
    ck.getOAuthPurpose.mockReturnValue(undefined);
    const req: any = mockRequest({ headers: {} });
    req.googleProfile = profile;
    const res: any = mockResponse();
    res.locals = {};
    await authController.googleCallback(req, res);
    expect(svc.loginWithGoogle).toHaveBeenCalledWith(profile, '9.9.9.9', 'unknown');
  });

  describe('verify', () => {
    it('first verification adds ?verified=1 and issues no session', async () => {
      svc.verifyEmailViaGoogle.mockResolvedValue({ alreadyVerified: false });
      const res = await call('verify');
      expect(svc.verifyEmailViaGoogle).toHaveBeenCalledWith('g@x.com');
      expect(redirectOf(res)).toBe(`${base}dashboard?verified=1`);
      expect(ck.setRefreshTokenCookie).not.toHaveBeenCalled();
    });
    it('already verified: no query flag', async () => {
      svc.verifyEmailViaGoogle.mockResolvedValue({ alreadyVerified: true });
      expect(redirectOf(await call('verify'))).toBe(`${base}dashboard`);
    });
    it('failure goes back to verify-email', async () => {
      svc.verifyEmailViaGoogle.mockRejectedValue(new Error('x'));
      expect(redirectOf(await call('verify'))).toBe(`${base}verify-email?error=google_auth_failed`);
    });
  });

  describe('reset', () => {
    it('redirects to reset-password with the token', async () => {
      svc.issueResetTokenViaGoogle.mockResolvedValue('tok123');
      expect(redirectOf(await call('reset'))).toBe(`${base}reset-password?token=tok123&via=google`);
    });
    it('does not reveal... redirects to email_not_found when no account', async () => {
      svc.issueResetTokenViaGoogle.mockResolvedValue(null);
      expect(redirectOf(await call('reset'))).toBe(`${base}forgot-password?error=email_not_found`);
    });
    it('failure goes back to forgot-password', async () => {
      svc.issueResetTokenViaGoogle.mockRejectedValue(new Error('x'));
      expect(redirectOf(await call('reset'))).toBe(`${base}forgot-password?error=google_auth_failed`);
    });
  });

  describe('link', () => {
    it('needs the refresh cookie', async () => {
      const res = await call('link', { cookies: {} });
      expect(redirectOf(res)).toBe(`${base}settings?tab=security?error=session_expired`);
      expect(svc.linkGoogleFromRefreshToken).not.toHaveBeenCalled();
    });
    it('links and redirects', async () => {
      svc.linkGoogleFromRefreshToken.mockResolvedValue(undefined);
      const res = await call('link', { cookies: { refresh: 'rt' } });
      expect(svc.linkGoogleFromRefreshToken).toHaveBeenCalledWith('rt', profile);
      expect(redirectOf(res)).toBe(`${base}settings?tab=security&google=linked`);
    });
    it('failure returns to settings with the AppError code', async () => {
      svc.linkGoogleFromRefreshToken.mockRejectedValue(new AppError('taken', 409, 'GOOGLE_TAKEN'));
      const r = redirectOf(await call('link', { cookies: { refresh: 'rt' } }));
      expect(r).toContain(`${base}settings?tab=security`);
      expect(r).toContain('error=google_auth_failed');
      expect(r).toContain('code=GOOGLE_TAKEN');
    });
  });

  describe('delete (web)', () => {
    it('requires reauth cookie', async () => {
      const res = await call('delete', { cookies: {} });
      expect(redirectOf(res)).toBe(`${base}settings?tab=account&delete=reauth_required`);
      expect(users.deleteMe).not.toHaveBeenCalled();
    });
    it('verifies, deletes, clears all cookies, redirects to login', async () => {
      svc.verifyGoogleReauthForSession.mockResolvedValue('u7');
      users.deleteMe.mockResolvedValue(undefined);
      const res = await call('delete', { cookies: { refresh: 'rt' } });
      expect(svc.verifyGoogleReauthForSession).toHaveBeenCalledWith('rt', profile);
      expect(users.deleteMe).toHaveBeenCalledWith('u7');
      expect(ck.clearRefreshTokenCookie).toHaveBeenCalledWith(res);
      expect(ck.clearCsrfCookie).toHaveBeenCalledWith(res);
      expect(ck.clearSessionHintCookie).toHaveBeenCalledWith(res);
      expect(redirectOf(res)).toBe(`${base}login?account=deleted`);
    });
    it('does not delete when reauth fails', async () => {
      svc.verifyGoogleReauthForSession.mockRejectedValue(new UnauthorizedError('no', 'REAUTH'));
      const res = await call('delete', { cookies: { refresh: 'rt' } });
      expect(users.deleteMe).not.toHaveBeenCalled();
      expect(redirectOf(res)).toBe(`${base}settings?tab=account&delete=failed&error=google_auth_failed&code=REAUTH`);
    });
  });
});

describe('googleCallback: no profile', () => {
  it('web: redirects to login with error', async () => {
    const res = await call(undefined, { profile: undefined });
    expect(redirectOf(res)).toBe(`${base}login?error=google_auth_failed`);
    expect(svc.loginWithGoogle).not.toHaveBeenCalled();
  });
  it('mobile: cleans up and returns to app', async () => {
    const res = await call(undefined, { profile: undefined, mobile: { flowId: 'F', challenge: 'c' } });
    expect(rd.del).toHaveBeenCalledWith('auth:google:mobile-flow:F');
    expect(ck.clearMobileOAuthFlowCookie).toHaveBeenCalledWith(res);
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
});

describe('googleCallback: mobile sign-in', () => {
  const mobile = { flowId: 'F1', challenge: 'chal' };
  it('stores a server-side ticket (no JWT in the URL) and cleans up the flow', async () => {
    const res = await call(undefined, { mobile });
    const [key, val, ex, ttl, nx] = rd.set.mock.calls[0];
    expect(key).toMatch(/^auth:google:mobile-ticket:[0-9a-f]{64}$/);
    expect(JSON.parse(val)).toEqual({ challenge: 'chal', result: login });
    expect([ex, ttl, nx]).toEqual(['EX', 90, 'NX']);
    const url = redirectOf(res);
    expect(url).toMatch(/^marketplat:\/\/oauth\/callback\?ticket=[A-Za-z0-9_-]{43}$/);
    expect(url).not.toContain('accessToken');
    expect(url).not.toContain('refreshToken');
    const ticket = url.split('ticket=')[1];
    expect(key).toBe(`auth:google:mobile-ticket:${crypto.createHash('sha256').update(ticket).digest('hex')}`);
    expect(rd.del).toHaveBeenCalledWith('auth:google:mobile-flow:F1');
    expect(ck.setRefreshTokenCookie).not.toHaveBeenCalled();
  });
  it('redis not OK -> error redirect to the app, no ticket URL', async () => {
    rd.set.mockResolvedValue(null);
    const res = await call(undefined, { mobile });
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
  it('mobile errors ignore purpose-specific redirects', async () => {
    svc.verifyEmailViaGoogle.mockRejectedValue(new Error('x'));
    const res = await call('verify', { mobile });
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
  it('cleanup failure during error path is swallowed', async () => {
    svc.loginWithGoogle.mockRejectedValue(new Error('x'));
    rd.del.mockRejectedValue(new Error('redis'));
    const res = await call(undefined, { mobile });
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
});

describe('googleCallback: mobile delete', () => {
  const mobile = { flowId: 'F2', challenge: 'chal', purpose: 'delete' as const, userId: 'u9', sessionId: 's9' };
  it('verifies the bound session, stores receipt BEFORE deleting, then redirects with ticket', async () => {
    svc.verifyGoogleReauthForSessionIdentity.mockResolvedValue('u9');
    const order: string[] = [];
    rd.set.mockImplementation(async () => { order.push('set'); return 'OK'; });
    users.deleteMe.mockImplementation(async () => { order.push('delete'); });
    const res = await call(undefined, { mobile });
    expect(svc.verifyGoogleReauthForSessionIdentity).toHaveBeenCalledWith('u9', 's9', profile);
    expect(order).toEqual(['set', 'delete']);
    expect(rd.set.mock.calls[0][0]).toMatch(/^auth:google:mobile-delete-ticket:[0-9a-f]{64}$/);
    expect(JSON.parse(rd.set.mock.calls[0][1])).toEqual({ challenge: 'chal', accountDeleted: true });
    expect(redirectOf(res)).toMatch(/^marketplat:\/\/oauth\/callback\?ticket=[A-Za-z0-9_-]{43}&action=deleted$/);
    expect(rd.del).toHaveBeenCalledWith('auth:google:mobile-flow:F2');
  });
  it.each([
    [{ ...mobile, userId: undefined }],
    [{ ...mobile, sessionId: undefined }],
  ])('rejects incomplete flow %#', async m => {
    const res = await call(undefined, { mobile: m });
    expect(svc.verifyGoogleReauthForSessionIdentity).not.toHaveBeenCalled();
    expect(users.deleteMe).not.toHaveBeenCalled();
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
  it('account stays intact when the receipt cannot be stored', async () => {
    svc.verifyGoogleReauthForSessionIdentity.mockResolvedValue('u9');
    rd.set.mockResolvedValue(null);
    const res = await call(undefined, { mobile });
    expect(users.deleteMe).not.toHaveBeenCalled();
    expect(redirectOf(res)).toBe('marketplat://oauth/callback?error=google_auth_failed');
  });
  it('account stays intact when reauth fails', async () => {
    svc.verifyGoogleReauthForSessionIdentity.mockRejectedValue(new Error('mismatch'));
    await call(undefined, { mobile });
    expect(users.deleteMe).not.toHaveBeenCalled();
    expect(rd.set).not.toHaveBeenCalled();
  });
});

describe('mobileGoogleDeleteStart', () => {
  const chal = 'A'.repeat(43);
  beforeEach(() => {
    (requireUser as jest.Mock).mockReturnValue({ userId: 'u1', sessionId: 's1' });
    svc.assertGoogleDeletionAvailable.mockResolvedValue(undefined);
  });
  it('201 with a 64-hex flow id, stored for 10 minutes bound to the session', async () => {
    const res: any = mockResponse(); const next = mockNext();
    await authController.mobileGoogleDeleteStart(mockRequest({ body: { codeChallenge: chal } }), res, next);
    expect(svc.assertGoogleDeletionAvailable).toHaveBeenCalledWith('u1', 's1');
    const [key, val, ex, ttl, nx] = rd.set.mock.calls[0];
    expect(key).toMatch(/^auth:google:mobile-flow:[0-9a-f]{64}$/);
    expect(JSON.parse(val)).toEqual({ challenge: chal, purpose: 'delete', userId: 'u1', sessionId: 's1' });
    expect([ex, ttl, nx]).toEqual(['EX', 600, 'NX']);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json.mock.calls[0][0].data.flowId).toBe(key.split(':').pop());
    expect(next).not.toHaveBeenCalled();
  });
  it.each([[undefined], [''], ['A'.repeat(42)], ['A'.repeat(44)], ['A'.repeat(42) + '+']])('rejects challenge %p', async c => {
    const res: any = mockResponse(); const next = mockNext();
    await authController.mobileGoogleDeleteStart(mockRequest({ body: { codeChallenge: c } }), res, next);
    expect(next).toHaveBeenCalledWith(expect.anything());
    expect(rd.set).not.toHaveBeenCalled();
  });
  it('unavailable deletion -> next(error), nothing stored', async () => {
    svc.assertGoogleDeletionAvailable.mockRejectedValue(new Error('no'));
    const next = mockNext();
    await authController.mobileGoogleDeleteStart(mockRequest({ body: { codeChallenge: chal } }), mockResponse(), next);
    expect(next).toHaveBeenCalled();
    expect(rd.set).not.toHaveBeenCalled();
  });
  it('redis NX failure -> next(error)', async () => {
    rd.set.mockResolvedValue(null);
    const res: any = mockResponse(); const next = mockNext();
    await authController.mobileGoogleDeleteStart(mockRequest({ body: { codeChallenge: chal } }), res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
  it('unauthenticated -> next(error)', async () => {
    (requireUser as jest.Mock).mockImplementation(() => { throw new UnauthorizedError('x'); });
    const next = mockNext();
    await authController.mobileGoogleDeleteStart(mockRequest({ body: { codeChallenge: chal } }), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(expect.any(UnauthorizedError));
  });
});

describe.each([
  ['mobileGoogleExchange', 'mobile-ticket'],
  ['mobileGoogleDeleteExchange', 'mobile-delete-ticket'],
] as const)('%s', (name, keyPart) => {
  const ticket = 'T'.repeat(43);
  const verifier = 'v'.repeat(50);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const ticketHash = crypto.createHash('sha256').update(ticket).digest('hex');
  const run = (body: any = { ticket, verifier }) => {
    const res: any = mockResponse(); const next = mockNext();
    return (authController as any)[name](mockRequest({ body }), res, next).then(() => ({ res, next }));
  };
  it('consumes atomically with the PKCE-derived challenge and ticket hash', async () => {
    rd.eval.mockResolvedValue(JSON.stringify({ challenge, accountDeleted: true, result: login }));
    await run();
    const [script, n, key, arg] = rd.eval.mock.calls[0];
    expect(typeof script).toBe('string');
    expect(script).toContain("redis.call('DEL'");
    expect([n, key, arg]).toEqual([1, `auth:google:${keyPart}:${ticketHash}`, challenge]);
  });
  it.each([[null], [false], [undefined], [5]])('invalid/used ticket (eval -> %p) is 401', async v => {
    rd.eval.mockResolvedValue(v);
    const { next, res } = await run();
    expect(next.mock.calls[0][0]).toBeInstanceOf(UnauthorizedError);
    expect(res.json).not.toHaveBeenCalled();
  });
  it.each([
    [{ ticket: 'short', verifier }],
    [{ ticket, verifier: 'x'.repeat(42) }],
    [{ ticket, verifier: 'x'.repeat(129) }],
    [{ ticket, verifier: 'bad verifier!' + 'x'.repeat(40) }],
    [{ ticket: ticket.slice(1) + '!', verifier }],
    [{}],
  ])('validation rejects %#', async body => {
    const { next } = await run(body);
    expect(next).toHaveBeenCalledWith(expect.anything());
    expect(rd.eval).not.toHaveBeenCalled();
  });
  it('redis failure -> next(error)', async () => {
    rd.eval.mockRejectedValue(new Error('down'));
    const { next } = await run();
    expect(next).toHaveBeenCalled();
  });
});

describe('mobileGoogleDeleteExchange success', () => {
  const ticket = 'T'.repeat(43), verifier = 'v'.repeat(50);
  it('clears cookies and confirms deletion', async () => {
    rd.eval.mockResolvedValue('{"accountDeleted":true}');
    const res: any = mockResponse(); const next = mockNext();
    await authController.mobileGoogleDeleteExchange(mockRequest({ body: { ticket, verifier } }), res, next);
    expect(ck.clearRefreshTokenCookie).toHaveBeenCalledWith(res);
    expect(ck.clearCsrfCookie).toHaveBeenCalledWith(res);
    expect(ck.clearSessionHintCookie).toHaveBeenCalledWith(res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toEqual({ accountDeleted: true });
  });
});

describe('mobileGoogleExchange success and payload checks', () => {
  const ticket = 'T'.repeat(43), verifier = 'v'.repeat(50);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const run = () => {
    const res: any = mockResponse(); const next = mockNext();
    return authController.mobileGoogleExchange(mockRequest({ body: { ticket, verifier } }), res, next).then(() => ({ res, next }));
  };
  it('issues the cookie-backed session and hides the refresh token from the body', async () => {
    rd.eval.mockResolvedValue(JSON.stringify({ challenge, result: login }));
    const { res, next } = await run();
    expect(next).not.toHaveBeenCalled();
    expect(ck.setRefreshTokenCookie).toHaveBeenCalledWith(res, 'r');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.tokens.refreshToken).toBeUndefined();
    expect(res.json.mock.calls[0][0].data.tokens.accessToken).toBe('a');
  });
  it.each([
    ['challenge mismatch', { challenge: 'other', result: login }],
    ['no result', { challenge }],
    ['no access token', { challenge, result: { tokens: { refreshToken: 'r' }, user: { id: 'u' } } }],
    ['no refresh token', { challenge, result: { tokens: { accessToken: 'a' }, user: { id: 'u' } } }],
    ['no user id', { challenge, result: { tokens: { accessToken: 'a', refreshToken: 'r' }, user: {} } }],
    ['no user', { challenge, result: { tokens: { accessToken: 'a', refreshToken: 'r' } } }],
    ['non-string tokens', { challenge, result: { tokens: { accessToken: 1, refreshToken: 2 }, user: { id: 'u' } } }],
  ])('rejects %s with 401 and sets no cookie', async (_n, payload) => {
    rd.eval.mockResolvedValue(JSON.stringify(payload));
    const { res, next } = await run();
    expect(next.mock.calls[0][0]).toBeInstanceOf(UnauthorizedError);
    expect(ck.setRefreshTokenCookie).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
  it('corrupt JSON payload -> next(error)', async () => {
    rd.eval.mockResolvedValue('{nope');
    const { next } = await run();
    expect(next).toHaveBeenCalled();
  });
});

describe('verifyEmail / resendVerification', () => {
  it('verifyEmail: 200 and passes the token', async () => {
    svc.verifyEmail.mockResolvedValue(undefined);
    const res: any = mockResponse(); const next = mockNext();
    await authController.verifyEmail(mockRequest({ body: { token: 'x'.repeat(40) } }), res, next);
    expect(svc.verifyEmail).toHaveBeenCalledWith('x'.repeat(40));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toEqual({ emailVerified: true });
  });
  it('verifyEmail: missing token -> next(error)', async () => {
    const next = mockNext();
    await authController.verifyEmail(mockRequest({ body: {} }), mockResponse(), next);
    expect(next).toHaveBeenCalled();
    expect(svc.verifyEmail).not.toHaveBeenCalled();
  });
  it('verifyEmail: service error propagates', async () => {
    const e = new Error('expired'); svc.verifyEmail.mockRejectedValue(e);
    const next = mockNext();
    await authController.verifyEmail(mockRequest({ body: { token: 'x'.repeat(40) } }), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('resendVerification: uses the authenticated user', async () => {
    (requireUser as jest.Mock).mockReturnValue({ userId: 'u5', sessionId: 's' });
    svc.resendVerification.mockResolvedValue(undefined);
    const res: any = mockResponse();
    await authController.resendVerification(mockRequest(), res, mockNext());
    expect(svc.resendVerification).toHaveBeenCalledWith('u5');
    expect(res.status).toHaveBeenCalledWith(200);
  });
  it('resendVerification: errors propagate', async () => {
    (requireUser as jest.Mock).mockReturnValue({ userId: 'u5', sessionId: 's' });
    const e = new AppError('done', 400, 'EMAIL_ALREADY_VERIFIED'); svc.resendVerification.mockRejectedValue(e);
    const next = mockNext();
    await authController.resendVerification(mockRequest(), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});
