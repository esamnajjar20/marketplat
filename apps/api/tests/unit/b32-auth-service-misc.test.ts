import { authService } from '../../src/modules/identity/auth/auth.service';
import { authRepository } from '../../src/modules/identity/auth/auth.repository';
import { tokenStore } from '../../src/shared/auth/tokenStore';
import { userCache } from '../../src/shared/cache/userCache';
import { prisma } from '../../src/config/prisma';
import { emailService } from '../../src/shared/email/emailService';
import { verifyRefreshToken, getTokenRemainingTTL } from '../../src/shared/auth/jwt';
import { withOAuthAccountResolutionLock } from '../../src/shared/locks/oauthLock';

jest.mock('../../src/modules/identity/auth/auth.repository', () => ({
  authRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/shared/auth/tokenStore', () => ({
  tokenStore: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/shared/cache/userCache', () => ({
  userCache: { invalidate: jest.fn(), set: jest.fn() },
}));
jest.mock('../../src/shared/email/emailService', () => ({
  emailService: { sendVerificationEmail: jest.fn() },
}));
jest.mock('../../src/shared/audit/auditLog', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
  AuditEvent: new Proxy({}, { get: (_t, k) => String(k) }),
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/auth/jwt', () => ({
  verifyRefreshToken: jest.fn(),
  getTokenRemainingTTL: jest.fn(),
  signTokenPair: jest.fn(),
  rotateTokenPair: jest.fn(),
}));
jest.mock('../../src/shared/locks/oauthLock', () => ({
  withOAuthAccountResolutionLock: jest.fn(async (_e: string, fn: () => any) => fn()),
}));
jest.mock('../../src/shared/locks/refreshLock', () => ({
  atomicRefreshRotate: jest.fn(),
  hashToken: jest.fn(),
  RotateResult: {},
}));
jest.mock('../../src/config/redis', () => ({ sessionRedis: {} }));
jest.mock('../../src/shared/auth/securityAlert', () => ({ sendSecurityAlert: jest.fn() }));
jest.mock('../../src/config/prisma', () => {
  const m: any = () => new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) });
  const p: any = {
    user: m(),
    passwordResetToken: m(),
    emailVerificationToken: m(),
    $transaction: jest.fn(),
  };
  return { prisma: p };
});

const P: any = prisma;
const ts: any = tokenStore;
const repo: any = authRepository;
const profile: any = { googleId: 'g1', email: ' Bob@X.com ', name: 'B' };

beforeEach(() => {
  jest.resetAllMocks();
  (withOAuthAccountResolutionLock as jest.Mock).mockImplementation(async (_e: string, fn: any) => fn());
  const { auditLog } = require('../../src/shared/audit/auditLog');
  (auditLog as jest.Mock).mockResolvedValue(undefined);
  (verifyRefreshToken as jest.Mock).mockReturnValue({ userId: 'u1', sessionId: 's1' });
  ts.isSessionActive.mockResolvedValue(true);
  ts.validateRefreshToken.mockResolvedValue(true);
});

const code = async (p: Promise<any>) => p.then(() => 'ok', (e: any) => e.code ?? e.message);

describe('verifyGoogleReauthForSessionIdentity / assertGoogleDeletionAvailable', () => {
  it('rejects an inactive session', async () => {
    ts.isSessionActive.mockResolvedValue(false);
    expect(await code(authService.verifyGoogleReauthForSessionIdentity('u1', 's1', profile))).toBe('SESSION_EXPIRED');
    expect(await code(authService.assertGoogleDeletionAvailable('u1', 's1'))).toBe('SESSION_EXPIRED');
  });
  it.each([null, { isActive: false }])('deactivated/missing user %p', async u => {
    P.user.findUnique.mockResolvedValue(u);
    expect(await code(authService.verifyGoogleReauthForSessionIdentity('u1', 's1', profile))).toBe('ACCOUNT_DEACTIVATED');
    expect(await code(authService.assertGoogleDeletionAvailable('u1', 's1'))).toBe('ACCOUNT_DEACTIVATED');
  });
  it.each([
    [{ id: 'u1', email: 'bob@x.com', googleId: null, isActive: true }],
    [{ id: 'u1', email: 'bob@x.com', googleId: 'other', isActive: true }],
    [{ id: 'u1', email: 'z@x.com', googleId: 'g1', isActive: true }],
  ])('mismatch %#', async u => {
    P.user.findUnique.mockResolvedValue(u);
    expect(await code(authService.verifyGoogleReauthForSessionIdentity('u1', 's1', profile))).toBe('GOOGLE_REAUTH_MISMATCH');
  });
  it('matches ignoring case and whitespace', async () => {
    P.user.findUnique.mockResolvedValue({ id: 'u1', email: 'BOB@x.com ', googleId: 'g1', isActive: true });
    await expect(authService.verifyGoogleReauthForSessionIdentity('u1', 's1', profile)).resolves.toBe('u1');
  });
  it('assertGoogleDeletionAvailable: no google link / linked', async () => {
    P.user.findUnique.mockResolvedValue({ googleId: null, isActive: true });
    expect(await code(authService.assertGoogleDeletionAvailable('u1', 's1'))).toBe('GOOGLE_REAUTH_UNAVAILABLE');
    P.user.findUnique.mockResolvedValue({ googleId: 'g', isActive: true });
    expect(await code(authService.assertGoogleDeletionAvailable('u1', 's1'))).toBe('ok');
  });
});

describe('verifyGoogleReauthForSession', () => {
  const run = () => authService.verifyGoogleReauthForSession('rt', profile);
  it('bad token', async () => {
    (verifyRefreshToken as jest.Mock).mockImplementation(() => { throw new Error('x'); });
    expect(await code(run())).toBe('SESSION_EXPIRED');
  });
  it('inactive session / invalid refresh token', async () => {
    ts.isSessionActive.mockResolvedValue(false);
    expect(await code(run())).toBe('SESSION_EXPIRED');
    ts.isSessionActive.mockResolvedValue(true);
    ts.validateRefreshToken.mockResolvedValue(false);
    expect(await code(run())).toBe('SESSION_EXPIRED');
  });
  it('deactivated, mismatch, success', async () => {
    P.user.findUnique.mockResolvedValue(null);
    expect(await code(run())).toBe('ACCOUNT_DEACTIVATED');
    P.user.findUnique.mockResolvedValue({ id: 'u1', email: 'bob@x.com', googleId: 'nope', isActive: true });
    expect(await code(run())).toBe('GOOGLE_REAUTH_MISMATCH');
    P.user.findUnique.mockResolvedValue({ id: 'u1', email: 'bob@x.com', googleId: 'g1', isActive: true });
    await expect(run()).resolves.toBe('u1');
  });
});

describe('linkGoogleFromRefreshToken', () => {
  const run = () => authService.linkGoogleFromRefreshToken('rt', profile);
  const user = { id: 'u1', isActive: true, googleId: null };
  it('bad token / inactive session / invalid token', async () => {
    (verifyRefreshToken as jest.Mock).mockImplementation(() => { throw new Error('x'); });
    expect(await code(run())).toBe('SESSION_EXPIRED');
    (verifyRefreshToken as jest.Mock).mockReturnValue({ userId: 'u1', sessionId: 's1' });
    ts.isSessionActive.mockResolvedValue(false);
    expect(await code(run())).toBe('SESSION_EXPIRED');
    ts.isSessionActive.mockResolvedValue(true);
    ts.validateRefreshToken.mockResolvedValue(false);
    expect(await code(run())).toBe('SESSION_EXPIRED');
  });
  it('email mismatch (missing or other user)', async () => {
    repo.findByEmail.mockResolvedValue(null);
    expect(await code(run())).toBe('GOOGLE_LINK_EMAIL_MISMATCH');
    repo.findByEmail.mockResolvedValue({ ...user, id: 'other' });
    expect(await code(run())).toBe('GOOGLE_LINK_EMAIL_MISMATCH');
  });
  it('deactivated', async () => {
    repo.findByEmail.mockResolvedValue({ ...user, isActive: false });
    expect(await code(run())).toBe('ACCOUNT_DEACTIVATED');
  });
  it('google id linked elsewhere', async () => {
    repo.findByEmail.mockResolvedValue(user);
    repo.findByGoogleId.mockResolvedValue({ id: 'other' });
    expect(await code(run())).toBe('GOOGLE_ALREADY_LINKED_ELSEWHERE');
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('already linked to the same id is a no-op', async () => {
    repo.findByEmail.mockResolvedValue({ ...user, googleId: 'g1' });
    repo.findByGoogleId.mockResolvedValue({ id: 'u1' });
    await run();
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('links, invalidates cache, and survives audit failure', async () => {
    repo.findByEmail.mockResolvedValue(user);
    repo.findByGoogleId.mockResolvedValue(null);
    const { auditLog } = require('../../src/shared/audit/auditLog');
    (auditLog as jest.Mock).mockRejectedValue(new Error('audit'));
    await run();
    expect(repo.linkGoogleAccount).toHaveBeenCalledWith('u1', 'g1');
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
    await new Promise(r => setImmediate(r));
    expect(require('../../src/shared/jobs/backgroundTask').reportBackgroundFailure).toHaveBeenCalled();
  });
});

describe('logout / logoutAll / revokeSession / getSessions', () => {
  it.each([[900, 1], [0, 0]])('logout ttl=%i blacklists %i times', async (ttl, n) => {
    (getTokenRemainingTTL as jest.Mock).mockReturnValue(ttl);
    await authService.logout('u1', 's1', 'at');
    expect(ts.deleteRefreshToken).toHaveBeenCalledWith('u1', 's1');
    expect(ts.blacklistAccessToken).toHaveBeenCalledTimes(n);
  });
  it.each([[900, 1], [-1, 0]])('logoutAll ttl=%i', async (ttl, n) => {
    (getTokenRemainingTTL as jest.Mock).mockReturnValue(ttl);
    await authService.logoutAll('u1', 'at');
    expect(ts.deleteAllRefreshTokens).toHaveBeenCalledWith('u1');
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
    expect(ts.blacklistAccessToken).toHaveBeenCalledTimes(n);
  });
  it('revokeSession: missing -> NotFound; present -> deletes', async () => {
    ts.getSessionMetadata.mockResolvedValue(null);
    await expect(authService.revokeSession('u1', 's2')).rejects.toThrow('Session not found');
    ts.getSessionMetadata.mockResolvedValue({});
    await authService.revokeSession('u1', 's2');
    expect(ts.deleteRefreshToken).toHaveBeenCalledWith('u1', 's2');
  });
  it('getSessions delegates', async () => {
    ts.getAllSessions.mockResolvedValue([1]);
    await expect(authService.getSessions('u1', 's1')).resolves.toEqual([1]);
    expect(ts.getAllSessions).toHaveBeenCalledWith('u1', 's1');
  });
});

describe('verifyEmailViaGoogle / issueResetTokenViaGoogle', () => {
  it('not found / deactivated / already verified', async () => {
    repo.findByEmail.mockResolvedValue(null);
    expect(await code(authService.verifyEmailViaGoogle('a@b.c'))).toBe('GOOGLE_VERIFY_USER_NOT_FOUND');
    repo.findByEmail.mockResolvedValue({ id: 'u', isActive: false });
    expect(await code(authService.verifyEmailViaGoogle('a@b.c'))).toBe('ACCOUNT_DEACTIVATED');
    repo.findByEmail.mockResolvedValue({ id: 'u', isActive: true, emailVerified: true });
    await expect(authService.verifyEmailViaGoogle('a@b.c')).resolves.toEqual({ alreadyVerified: true });
    expect(P.$transaction).not.toHaveBeenCalled();
  });
  it('verifies, sweeps tokens, invalidates cache', async () => {
    repo.findByEmail.mockResolvedValue({ id: 'u', isActive: true, emailVerified: false });
    P.$transaction.mockResolvedValue([]);
    await expect(authService.verifyEmailViaGoogle('a@b.c')).resolves.toEqual({ alreadyVerified: false });
    expect(P.emailVerificationToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u', used: false }, data: { used: true } });
    expect(userCache.invalidate).toHaveBeenCalledWith('u');
  });
  it('issueResetTokenViaGoogle: null for missing/inactive', async () => {
    repo.findByEmail.mockResolvedValue(null);
    await expect(authService.issueResetTokenViaGoogle('a@b.c')).resolves.toBeNull();
    repo.findByEmail.mockResolvedValue({ id: 'u', isActive: false });
    await expect(authService.issueResetTokenViaGoogle('a@b.c')).resolves.toBeNull();
  });
  it('issueResetTokenViaGoogle stores only the hash', async () => {
    repo.findByEmail.mockResolvedValue({ id: 'u', isActive: true });
    const t = await authService.issueResetTokenViaGoogle('a@b.c');
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    const data = P.passwordResetToken.create.mock.calls[0][0].data;
    expect(data.token).toBeNull();
    expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(data.tokenHash).not.toBe(t);
    expect(P.passwordResetToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u', used: false } });
  });
});

describe('verifyEmail', () => {
  const future = new Date(Date.now() + 1e6);
  const past = new Date(Date.now() - 1e6);
  const rec = (o: any = {}) => ({ id: 'r1', userId: 'u', used: false, expiresAt: future, user: { emailVerified: false, isActive: true }, ...o });
  const tx: any = { emailVerificationToken: { updateMany: jest.fn() }, user: { update: jest.fn(), findUnique: jest.fn() } };
  beforeEach(() => {
    P.$transaction.mockImplementation(async (fn: any) => fn(tx));
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 });
  });
  it('falls back to legacy plaintext lookup, then invalid', async () => {
    P.emailVerificationToken.findUnique.mockResolvedValue(null);
    expect(await code(authService.verifyEmail('t'))).toBe('INVALID_VERIFICATION_TOKEN');
    expect(P.emailVerificationToken.findUnique).toHaveBeenCalledTimes(2);
    expect(P.emailVerificationToken.findUnique.mock.calls[1][0]).toEqual({ where: { token: 't' }, include: { user: true } });
  });
  it('already verified user is idempotent', async () => {
    P.emailVerificationToken.findUnique.mockResolvedValue(rec({ used: true, expiresAt: past, user: { emailVerified: true, isActive: true } }));
    await authService.verifyEmail('t');
    expect(P.$transaction).not.toHaveBeenCalled();
  });
  it.each([[{ expiresAt: past }], [{ used: true }], [{ user: { emailVerified: false, isActive: false } }]])('rejects %#', async o => {
    P.emailVerificationToken.findUnique.mockResolvedValue(rec(o));
    expect(await code(authService.verifyEmail('t'))).toBe('INVALID_VERIFICATION_TOKEN');
  });
  it('claims token and verifies user', async () => {
    P.emailVerificationToken.findUnique.mockResolvedValue(rec());
    await authService.verifyEmail('t');
    expect(tx.user.update).toHaveBeenCalled();
    expect(tx.emailVerificationToken.updateMany.mock.calls[0][0].data.token).toBeNull();
    expect(userCache.invalidate).toHaveBeenCalledWith('u');
  });
  it('lost race: verified meanwhile -> ok; otherwise invalid', async () => {
    P.emailVerificationToken.findUnique.mockResolvedValue(rec());
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 });
    tx.user.findUnique.mockResolvedValue({ emailVerified: true });
    await authService.verifyEmail('t');
    expect(tx.user.update).not.toHaveBeenCalled();
    tx.user.findUnique.mockResolvedValue({ emailVerified: false });
    expect(await code(authService.verifyEmail('t'))).toBe('INVALID_VERIFICATION_TOKEN');
    tx.user.findUnique.mockResolvedValue(null);
    expect(await code(authService.verifyEmail('t'))).toBe('INVALID_VERIFICATION_TOKEN');
  });
});

describe('resendVerification', () => {
  it('missing / inactive / verified', async () => {
    P.user.findUnique.mockResolvedValue(null);
    expect(await code(authService.resendVerification('u'))).toBe('USER_NOT_FOUND');
    P.user.findUnique.mockResolvedValue({ isActive: false });
    expect(await code(authService.resendVerification('u'))).toBe('ACCOUNT_DEACTIVATED');
    P.user.findUnique.mockResolvedValue({ isActive: true, emailVerified: true });
    expect(await code(authService.resendVerification('u'))).toBe('EMAIL_ALREADY_VERIFIED');
  });
  it('replaces unused tokens and emails the raw token', async () => {
    P.user.findUnique.mockResolvedValue({ id: 'u', email: 'a@b.c', isActive: true, emailVerified: false });
    await authService.resendVerification('u');
    expect(P.emailVerificationToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u', used: false } });
    const [to, raw] = (emailService.sendVerificationEmail as jest.Mock).mock.calls[0];
    expect(to).toBe('a@b.c');
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    expect(P.emailVerificationToken.create.mock.calls[0][0].data.tokenHash).not.toBe(raw);
  });
});

describe('loginWithGoogle branches', () => {
  const { signTokenPair } = require('../../src/shared/auth/jwt');
  const { auditLog } = require('../../src/shared/audit/auditLog');
  const gp: any = { googleId: 'g1', email: 'bob@x.com', name: 'Bob', avatarUrl: 'a' };
  const u = (o: any = {}) => ({ id: 'u1', email: 'bob@x.com', name: 'Bob', role: 'BUYER', isActive: true, provider: 'LOCAL', googleId: null, ...o });
  beforeEach(() => {
    (signTokenPair as jest.Mock).mockReturnValue({ accessToken: 'a', refreshToken: 'r', sessionId: 's9' });
  });
  it('known google id but deactivated', async () => {
    repo.findByGoogleId.mockResolvedValue(u({ isActive: false }));
    expect(await code(authService.loginWithGoogle(gp))).toBe('ACCOUNT_DEACTIVATED');
  });
  it('email account deactivated', async () => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(u({ isActive: false }));
    expect(await code(authService.loginWithGoogle(gp))).toBe('ACCOUNT_DEACTIVATED');
  });
  it('email account linked to a different google identity', async () => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(u({ googleId: 'other' }));
    expect(await code(authService.loginWithGoogle(gp))).toBe('GOOGLE_ALREADY_LINKED_ELSEWHERE');
  });
  it('local-only account is refused (no blind linking)', async () => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(u());
    expect(await code(authService.loginWithGoogle(gp))).toBe('OAUTH_EMAIL_ALREADY_REGISTERED');
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('defensive race path links and issues a session', async () => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(u({ googleId: 'g1' }));
    repo.linkGoogleAccount.mockResolvedValue(u({ googleId: 'g1' }));
    (auditLog as jest.Mock).mockRejectedValue(new Error('a'));
    const res: any = await authService.loginWithGoogle(gp);
    expect(res.tokens).toBeDefined();
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
  });
  it('brand new user is created and signed up', async () => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(null);
    repo.createWithGoogle.mockResolvedValue(u({ provider: 'GOOGLE', googleId: 'g1' }));
    (auditLog as jest.Mock).mockRejectedValue(new Error('a'));
    const res: any = await authService.loginWithGoogle(gp);
    expect(repo.createWithGoogle).toHaveBeenCalledWith({ name: 'Bob', email: 'bob@x.com', googleId: 'g1', avatarUrl: 'a' });
    expect(res.tokens).toBeDefined();
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'OAUTH_SIGNUP' }));
  });
  it('known google id signs in and audits OAUTH_LOGIN even if audit rejects', async () => {
    repo.findByGoogleId.mockResolvedValue(u({ googleId: 'g1' }));
    (auditLog as jest.Mock).mockRejectedValue(new Error('a'));
    await authService.loginWithGoogle(gp, '1.1.1.1', 'ua');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'OAUTH_LOGIN', ip: '1.1.1.1' }));
  });
});
