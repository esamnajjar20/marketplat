const prismaMock: any = {
  user: { findUnique: jest.fn() },
  emailVerificationToken: { deleteMany: jest.fn(), create: jest.fn() },
};
jest.mock('../../src/config/prisma', () => ({ prisma: prismaMock }));
jest.mock('../../src/config/redis', () => ({ sessionRedis: { setex: jest.fn(), get: jest.fn() } }));
jest.mock('../../src/modules/identity/auth/auth.repository', () => ({
  authRepository: {
    findByEmail: jest.fn(), findByPhone: jest.fn(), create: jest.fn(), deleteById: jest.fn(),
    findByGoogleId: jest.fn(), linkGoogleAccount: jest.fn(), createWithGoogle: jest.fn(),
  },
}));
jest.mock('../../src/shared/auth/jwt', () => ({
  signTokenPair: jest.fn(), rotateTokenPair: jest.fn(), verifyRefreshToken: jest.fn(), getTokenRemainingTTL: jest.fn(),
}));
jest.mock('../../src/shared/auth/tokenStore', () => ({
  tokenStore: {
    saveRefreshToken: jest.fn(), deleteRefreshToken: jest.fn(), deleteAllRefreshTokens: jest.fn(),
    isSessionActive: jest.fn(), validateRefreshToken: jest.fn(), extendSession: jest.fn(),
    updateSessionLastSeen: jest.fn(), blacklistAccessToken: jest.fn(), getSessionMetadata: jest.fn(),
    getAllSessions: jest.fn(),
  },
}));
jest.mock('../../src/shared/locks/refreshLock', () => ({
  atomicRefreshRotate: jest.fn(),
  hashToken: (t: string) => `h(${t})`,
  RotateResult: { SUCCESS: 'SUCCESS', TOKEN_MISMATCH: 'TOKEN_MISMATCH', TOKEN_NOT_FOUND: 'TOKEN_NOT_FOUND', REDIS_ERROR: 'REDIS_ERROR' },
}));
jest.mock('../../src/shared/locks/oauthLock', () => ({
  withOAuthAccountResolutionLock: jest.fn((_k: string, fn: () => Promise<any>) => fn()),
}));
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { invalidate: jest.fn(), set: jest.fn(), getOrFetch: jest.fn() } }));
jest.mock('../../src/shared/audit/auditLog', () => ({
  auditLog: jest.fn(),
  AuditEvent: new Proxy({}, { get: (_t, k: string) => k }),
}));
jest.mock('../../src/shared/auth/securityAlert', () => ({ sendSecurityAlert: jest.fn() }));
jest.mock('../../src/shared/email/emailService', () => ({ emailService: { sendVerificationEmail: jest.fn() } }));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/shared/auth/hash', () => ({
  hashPassword: jest.fn().mockResolvedValue('HASHED'), comparePasswordOrDummy: jest.fn(),
}));

import { authService } from '../../src/modules/identity/auth/auth.service';
import { authRepository } from '../../src/modules/identity/auth/auth.repository';
import * as jwt from '../../src/shared/auth/jwt';
import { tokenStore } from '../../src/shared/auth/tokenStore';
import { atomicRefreshRotate } from '../../src/shared/locks/refreshLock';
import { sessionRedis } from '../../src/config/redis';
import { userCache } from '../../src/shared/cache/userCache';
import { auditLog } from '../../src/shared/audit/auditLog';
import { sendSecurityAlert } from '../../src/shared/auth/securityAlert';
import { emailService } from '../../src/shared/email/emailService';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { hashPassword } from '../../src/shared/auth/hash';

const repo: any = authRepository;
const ts: any = tokenStore;
const j: any = jwt;
const redis: any = sessionRedis;
const uc: any = userCache;
const flush = () => new Promise(r => setImmediate(r));

const pair = { accessToken: 'AT', refreshToken: 'RT', sessionId: 'S1', expiresIn: 900 };
const dbUser = { id: 'u1', name: 'N', email: 'n@x.com', role: 'USER', isActive: true, emailVerified: false, needsProfileCompletion: false, googleId: null, provider: 'LOCAL' };
const profile = { email: 'n@x.com', googleId: 'g1', name: 'N', avatarUrl: 'http://a' };

beforeEach(() => {
  jest.resetAllMocks();
  (hashPassword as jest.Mock).mockResolvedValue('HASHED');
  (auditLog as jest.Mock).mockResolvedValue(undefined);
  (jest.requireMock('../../src/shared/locks/oauthLock').withOAuthAccountResolutionLock as jest.Mock).mockImplementation((_k: string, fn: any) => fn());
  j.signTokenPair.mockReturnValue(pair);
  ts.saveRefreshToken.mockResolvedValue(undefined);
  ts.deleteRefreshToken.mockResolvedValue(undefined);
  ts.deleteAllRefreshTokens.mockResolvedValue(undefined);
  ts.blacklistAccessToken.mockResolvedValue(undefined);
  uc.set.mockResolvedValue(undefined);
  uc.invalidate.mockResolvedValue(undefined);
  prismaMock.emailVerificationToken.deleteMany.mockResolvedValue({});
  prismaMock.emailVerificationToken.create.mockResolvedValue({});
  (emailService.sendVerificationEmail as jest.Mock).mockResolvedValue(undefined);
});

describe('register', () => {
  const input: any = { name: 'N', email: 'n@x.com', password: 'pw', phone: '0599', city: 'Gaza' };
  beforeEach(() => { repo.findByEmail.mockResolvedValue(null); repo.findByPhone.mockResolvedValue(null); repo.create.mockResolvedValue(dbUser); });

  it('duplicate email', async () => {
    repo.findByEmail.mockResolvedValue(dbUser);
    await expect(authService.register(input)).rejects.toMatchObject({ code: 'EMAIL_ALREADY_EXISTS' });
    expect(repo.create).not.toHaveBeenCalled();
  });
  it('duplicate phone', async () => {
    repo.findByPhone.mockResolvedValue(dbUser);
    await expect(authService.register(input)).rejects.toMatchObject({ code: 'PHONE_ALREADY_EXISTS' });
  });
  it('skips the phone lookup when no phone given', async () => {
    await authService.register({ ...input, phone: undefined });
    expect(repo.findByPhone).not.toHaveBeenCalled();
  });
  it('creates user with hashed password, issues session, dispatches verification email', async () => {
    const r = await authService.register(input, '1.1.1.1', 'UA');
    expect(repo.create).toHaveBeenCalledWith({ name: 'N', email: 'n@x.com', passwordHash: 'HASHED', phone: '0599', city: 'Gaza' });
    expect(ts.saveRefreshToken).toHaveBeenCalledWith('u1', 'S1', 'RT', expect.objectContaining({ userAgent: 'UA', ip: '1.1.1.1', rawIp: '1.1.1.1' }));
    expect(uc.set).toHaveBeenCalledWith({ id: 'u1', role: 'USER', isActive: true, emailVerified: false, needsProfileCompletion: false });
    expect(r.tokens).toEqual({ accessToken: 'AT', refreshToken: 'RT', expiresIn: 900 });
    expect(r.user).toMatchObject({ id: 'u1', email: 'n@x.com' });
    await flush();
    expect(emailService.sendVerificationEmail).toHaveBeenCalledWith('n@x.com', expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'REGISTER', userId: 'u1' }));
  });
  it('defaults ip and user agent to unknown', async () => {
    await authService.register(input);
    expect(ts.saveRefreshToken.mock.calls[0][3]).toMatchObject({ userAgent: 'unknown', ip: 'unknown' });
  });
  it('verification-email failure never fails registration', async () => {
    (emailService.sendVerificationEmail as jest.Mock).mockRejectedValue(new Error('smtp'));
    await expect(authService.register(input)).resolves.toBeDefined();
    await flush();
  });
  it('non-Error verification failure is tolerated', async () => {
    prismaMock.emailVerificationToken.create.mockRejectedValue('x');
    await expect(authService.register(input)).resolves.toBeDefined();
    await flush();
  });
  it('session failure: deletes orphan user and returns 503', async () => {
    ts.saveRefreshToken.mockRejectedValue(new Error('redis'));
    await expect(authService.register(input)).rejects.toMatchObject({ statusCode: 503 });
    expect(repo.deleteById).toHaveBeenCalledWith('u1');
    expect(ts.deleteRefreshToken).toHaveBeenCalledWith('u1', 'S1');
    expect(uc.invalidate).toHaveBeenCalledWith('u1');
  });
  it('orphan cleanup failure still yields 503', async () => {
    ts.saveRefreshToken.mockRejectedValue('redis');
    repo.deleteById.mockRejectedValue(new Error('db'));
    await expect(authService.register(input)).rejects.toMatchObject({ statusCode: 503 });
  });
  it('cache failure also rolls back the session', async () => {
    uc.set.mockRejectedValue(new Error('cache'));
    await expect(authService.register(input)).rejects.toMatchObject({ statusCode: 503 });
    expect(ts.deleteRefreshToken).toHaveBeenCalled();
  });
  it('audit failure is reported, not thrown', async () => {
    (auditLog as jest.Mock).mockRejectedValue(new Error('a'));
    await authService.register(input);
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
});

describe('logout / logoutAll / revoke / sessions', () => {
  it('logout blacklists a live access token for its remaining ttl', async () => {
    j.getTokenRemainingTTL.mockReturnValue(120);
    await authService.logout('u1', 's1', 'AT', '2.2.2.2');
    expect(ts.deleteRefreshToken).toHaveBeenCalledWith('u1', 's1');
    expect(ts.blacklistAccessToken).toHaveBeenCalledWith('AT', 120);
    expect(auditLog).toHaveBeenCalledWith({ event: 'LOGOUT', userId: 'u1', sessionId: 's1', ip: '2.2.2.2' });
  });
  it('logout skips blacklist when the token already expired', async () => {
    j.getTokenRemainingTTL.mockReturnValue(0);
    await authService.logout('u1', 's1', 'AT');
    expect(ts.blacklistAccessToken).not.toHaveBeenCalled();
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ ip: 'unknown' }));
  });
  it('logout audit failure is reported', async () => {
    j.getTokenRemainingTTL.mockReturnValue(0);
    (auditLog as jest.Mock).mockRejectedValue(new Error('x'));
    await authService.logout('u1', 's1', 'AT');
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('logoutAll revokes every session, invalidates cache, blacklists token', async () => {
    j.getTokenRemainingTTL.mockReturnValue(50);
    await authService.logoutAll('u1', 'AT');
    expect(ts.deleteAllRefreshTokens).toHaveBeenCalledWith('u1');
    expect(uc.invalidate).toHaveBeenCalledWith('u1');
    expect(ts.blacklistAccessToken).toHaveBeenCalledWith('AT', 50);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'LOGOUT_ALL' }));
  });
  it('logoutAll without a live token skips blacklist and audit failure is reported', async () => {
    j.getTokenRemainingTTL.mockReturnValue(0);
    (auditLog as jest.Mock).mockRejectedValue(new Error('x'));
    await authService.logoutAll('u1', 'AT');
    await flush();
    expect(ts.blacklistAccessToken).not.toHaveBeenCalled();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('logout fails loudly when redis delete fails', async () => {
    j.getTokenRemainingTTL.mockReturnValue(0);
    ts.deleteRefreshToken.mockRejectedValue(new Error('redis'));
    await expect(authService.logout('u1', 's1', 'AT')).rejects.toThrow('redis');
  });
  it('revokeSession: unknown session -> NotFound, nothing deleted', async () => {
    ts.getSessionMetadata.mockResolvedValue(null);
    await expect(authService.revokeSession('u1', 'sX')).rejects.toMatchObject({ statusCode: 404 });
    expect(ts.deleteRefreshToken).not.toHaveBeenCalled();
  });
  it('revokeSession deletes the target only and audits', async () => {
    ts.getSessionMetadata.mockResolvedValue({ ip: 'x' });
    await authService.revokeSession('u1', 'sX');
    expect(ts.deleteRefreshToken).toHaveBeenCalledWith('u1', 'sX');
    expect(auditLog).toHaveBeenCalledWith({ event: 'SESSION_REVOKED', userId: 'u1', sessionId: 'sX' });
  });
  it('revokeSession audit failure is reported', async () => {
    ts.getSessionMetadata.mockResolvedValue({});
    (auditLog as jest.Mock).mockRejectedValue(new Error('x'));
    await authService.revokeSession('u1', 'sX');
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('getSessions delegates with the current session id', async () => {
    ts.getAllSessions.mockResolvedValue([{ id: 's' }]);
    await expect(authService.getSessions('u1', 'cur')).resolves.toEqual([{ id: 's' }]);
    expect(ts.getAllSessions).toHaveBeenCalledWith('u1', 'cur');
  });
});

describe('refresh', () => {
  const payload = { userId: 'u1', sessionId: 's1' };
  const fresh = { accessToken: 'A2', refreshToken: 'R2', expiresIn: 900 };
  beforeEach(() => {
    j.verifyRefreshToken.mockReturnValue(payload);
    ts.isSessionActive.mockResolvedValue(true);
    uc.getOrFetch.mockResolvedValue({ isActive: true });
    j.rotateTokenPair.mockReturnValue(fresh);
    (atomicRefreshRotate as jest.Mock).mockResolvedValue('SUCCESS');
    redis.setex.mockResolvedValue('OK');
    ts.extendSession.mockResolvedValue(undefined);
    ts.updateSessionLastSeen.mockResolvedValue(undefined);
  });
  const expectGeneric = (p: Promise<any>) => expect(p).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });

  it('invalid jwt -> generic session expired', async () => {
    j.verifyRefreshToken.mockImplementation(() => { throw new Error('bad'); });
    await expectGeneric(authService.refresh('x'));
    expect(atomicRefreshRotate).not.toHaveBeenCalled();
  });
  it('inactive session -> generic', async () => {
    ts.isSessionActive.mockResolvedValue(false);
    await expectGeneric(authService.refresh('x'));
  });
  it.each([[null], [{ isActive: false }]])('missing/inactive user %p -> generic, no rotation', async u => {
    uc.getOrFetch.mockResolvedValue(u);
    await expectGeneric(authService.refresh('x'));
    expect(atomicRefreshRotate).not.toHaveBeenCalled();
  });
  it('success: rotates, writes 60s grace key, extends session, audits', async () => {
    const r = await authService.refresh('old');
    expect(r).toEqual(fresh);
    expect(atomicRefreshRotate).toHaveBeenCalledWith('u1', 's1', 'old', 'R2');
    expect(redis.setex).toHaveBeenCalledWith('refresh:grace:u1:s1:h(old)', 60, JSON.stringify(fresh));
    expect(ts.extendSession).toHaveBeenCalledWith('u1', 's1');
    expect(ts.updateSessionLastSeen).toHaveBeenCalledWith('u1', 's1');
    expect(auditLog).toHaveBeenCalledWith({ event: 'TOKEN_REFRESHED', userId: 'u1', sessionId: 's1' });
  });
  it('success still returns tokens when the grace write fails', async () => {
    redis.setex.mockRejectedValue(new Error('r'));
    await expect(authService.refresh('old')).resolves.toEqual(fresh);
  });
  it('success still returns tokens when the grace write fails with a non-Error', async () => {
    redis.setex.mockRejectedValue('r');
    await expect(authService.refresh('old')).resolves.toEqual(fresh);
  });
  it.each([
    ['extend', () => ts.extendSession.mockRejectedValue(new Error('e'))],
    ['last-seen', () => ts.updateSessionLastSeen.mockRejectedValue('e')],
  ])('success still returns tokens when %s fails', async (_n, setup) => {
    setup();
    await expect(authService.refresh('old')).resolves.toEqual(fresh);
  });
  it('audit failure is reported only', async () => {
    (auditLog as jest.Mock).mockRejectedValue(new Error('a'));
    await authService.refresh('old');
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });

  describe('TOKEN_MISMATCH', () => {
    beforeEach(() => (atomicRefreshRotate as jest.Mock).mockResolvedValue('TOKEN_MISMATCH'));
    it('grace hit returns the cached rotation and revokes nothing', async () => {
      redis.get.mockResolvedValue(JSON.stringify(fresh));
      await expect(authService.refresh('old')).resolves.toEqual(fresh);
      expect(redis.get).toHaveBeenCalledWith('refresh:grace:u1:s1:h(old)');
      expect(ts.deleteAllRefreshTokens).not.toHaveBeenCalled();
    });
    it('no grace entry = reuse: revoke all sessions, invalidate cache, alert, generic error', async () => {
      redis.get.mockResolvedValue(null);
      (sendSecurityAlert as jest.Mock).mockResolvedValue(undefined);
      await expectGeneric(authService.refresh('old'));
      expect(ts.deleteAllRefreshTokens).toHaveBeenCalledWith('u1');
      expect(uc.invalidate).toHaveBeenCalledWith('u1');
      await flush();
      expect(auditLog).toHaveBeenCalledWith({ event: 'TOKEN_REUSE_DETECTED', userId: 'u1', sessionId: 's1' });
      expect(sendSecurityAlert).toHaveBeenCalledWith({ userId: 'u1', sessionId: 's1', event: 'TOKEN_REUSE' });
    });
    it('grace lookup error falls through to reuse handling', async () => {
      redis.get.mockRejectedValue(new Error('r'));
      (sendSecurityAlert as jest.Mock).mockResolvedValue(undefined);
      await expectGeneric(authService.refresh('old'));
      expect(ts.deleteAllRefreshTokens).toHaveBeenCalled();
    });
    it('corrupt grace JSON (non-Error path) also falls through', async () => {
      redis.get.mockResolvedValue('{bad');
      (sendSecurityAlert as jest.Mock).mockResolvedValue(undefined);
      await expectGeneric(authService.refresh('old'));
      expect(ts.deleteAllRefreshTokens).toHaveBeenCalled();
    });
    it('alert failure is reported in background', async () => {
      redis.get.mockResolvedValue(null);
      (sendSecurityAlert as jest.Mock).mockRejectedValue(new Error('a'));
      await expectGeneric(authService.refresh('old'));
      await flush();
      expect(reportBackgroundFailure).toHaveBeenCalled();
    });
  });
  it('TOKEN_NOT_FOUND -> generic', async () => {
    (atomicRefreshRotate as jest.Mock).mockResolvedValue('TOKEN_NOT_FOUND');
    await expectGeneric(authService.refresh('old'));
  });
  it('REDIS_ERROR -> 503', async () => {
    (atomicRefreshRotate as jest.Mock).mockResolvedValue('REDIS_ERROR');
    await expect(authService.refresh('old')).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('assertGoogleDeletionAvailable', () => {
  it('session gone', async () => {
    ts.isSessionActive.mockResolvedValue(false);
    await expect(authService.assertGoogleDeletionAvailable('u1', 's1')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
  it.each([[null], [{ googleId: 'g', isActive: false }]])('missing/inactive %p', async u => {
    ts.isSessionActive.mockResolvedValue(true);
    prismaMock.user.findUnique.mockResolvedValue(u);
    await expect(authService.assertGoogleDeletionAvailable('u1', 's1')).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });
  it('no linked google', async () => {
    ts.isSessionActive.mockResolvedValue(true);
    prismaMock.user.findUnique.mockResolvedValue({ googleId: null, isActive: true });
    await expect(authService.assertGoogleDeletionAvailable('u1', 's1')).rejects.toMatchObject({ code: 'GOOGLE_REAUTH_UNAVAILABLE' });
  });
  it('ok when linked', async () => {
    ts.isSessionActive.mockResolvedValue(true);
    prismaMock.user.findUnique.mockResolvedValue({ googleId: 'g', isActive: true });
    await expect(authService.assertGoogleDeletionAvailable('u1', 's1')).resolves.toBeUndefined();
  });
});

describe('verifyGoogleReauthForSession', () => {
  const dbu = { id: 'u1', email: ' N@X.com ', googleId: 'g1', isActive: true };
  beforeEach(() => {
    j.verifyRefreshToken.mockReturnValue({ userId: 'u1', sessionId: 's1' });
    ts.isSessionActive.mockResolvedValue(true);
    ts.validateRefreshToken.mockResolvedValue(true);
    prismaMock.user.findUnique.mockResolvedValue(dbu);
  });
  const run = (p: any = profile) => authService.verifyGoogleReauthForSession('rt', p);
  it('returns the user id when everything matches (email compared trimmed, case-insensitive)', async () => {
    await expect(run()).resolves.toBe('u1');
    expect(ts.validateRefreshToken).toHaveBeenCalledWith('u1', 's1', 'rt');
  });
  it('bad jwt', async () => {
    j.verifyRefreshToken.mockImplementation(() => { throw new Error('x'); });
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it('inactive session', async () => {
    ts.isSessionActive.mockResolvedValue(false);
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it('refresh token no longer valid', async () => {
    ts.validateRefreshToken.mockResolvedValue(false);
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it.each([[null], [{ ...dbu, isActive: false }]])('missing/inactive user %p', async u => {
    prismaMock.user.findUnique.mockResolvedValue(u);
    await expect(run()).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });
  it.each([
    ['no linked google', { ...dbu, googleId: null }, profile],
    ['different google id', dbu, { ...profile, googleId: 'g2' }],
    ['different email', dbu, { ...profile, email: 'other@x.com' }],
  ])('mismatch: %s', async (_n, u, p) => {
    prismaMock.user.findUnique.mockResolvedValue(u);
    await expect(run(p)).rejects.toMatchObject({ code: 'GOOGLE_REAUTH_MISMATCH' });
  });
});

describe('linkGoogleFromRefreshToken', () => {
  const user = { ...dbUser, id: 'u1', googleId: null };
  beforeEach(() => {
    j.verifyRefreshToken.mockReturnValue({ userId: 'u1', sessionId: 's1' });
    ts.isSessionActive.mockResolvedValue(true);
    ts.validateRefreshToken.mockResolvedValue(true);
    repo.findByEmail.mockResolvedValue(user);
    repo.findByGoogleId.mockResolvedValue(null);
    repo.linkGoogleAccount.mockResolvedValue({ ...user, googleId: 'g1' });
  });
  const run = () => authService.linkGoogleFromRefreshToken('rt', profile);
  it('bad jwt / inactive session / invalid token are all generic', async () => {
    j.verifyRefreshToken.mockImplementationOnce(() => { throw new Error('x'); });
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    ts.isSessionActive.mockResolvedValueOnce(false);
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    ts.validateRefreshToken.mockResolvedValueOnce(false);
    await expect(run()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it.each([[null], [{ ...user, id: 'someone-else' }]])('email must belong to the session user (%p)', async u => {
    repo.findByEmail.mockResolvedValue(u);
    await expect(run()).rejects.toMatchObject({ code: 'GOOGLE_LINK_EMAIL_MISMATCH' });
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('inactive account', async () => {
    repo.findByEmail.mockResolvedValue({ ...user, isActive: false });
    await expect(run()).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });
  it('google id owned by another account', async () => {
    repo.findByGoogleId.mockResolvedValue({ id: 'other' });
    await expect(run()).rejects.toMatchObject({ code: 'GOOGLE_ALREADY_LINKED_ELSEWHERE' });
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('already linked to this same google id is a no-op', async () => {
    repo.findByEmail.mockResolvedValue({ ...user, googleId: 'g1' });
    repo.findByGoogleId.mockResolvedValue({ id: 'u1' });
    await expect(run()).resolves.toBeUndefined();
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
  it('links, invalidates cache and audits with settings source', async () => {
    await run();
    expect(repo.linkGoogleAccount).toHaveBeenCalledWith('u1', 'g1');
    expect(uc.invalidate).toHaveBeenCalledWith('u1');
    expect(auditLog).toHaveBeenCalledWith({ event: 'OAUTH_ACCOUNT_LINKED', userId: 'u1', sessionId: 's1', details: { provider: 'google', source: 'settings' } });
  });
  it('audit failure is reported', async () => {
    (auditLog as jest.Mock).mockRejectedValue(new Error('x'));
    await run();
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
});

describe('loginWithGoogle: remaining branches', () => {
  beforeEach(() => {
    repo.findByGoogleId.mockResolvedValue(null);
    repo.findByEmail.mockResolvedValue(null);
    repo.createWithGoogle.mockResolvedValue({ ...dbUser, needsProfileCompletion: true });
  });
  it('brand-new user: created via google, session issued, OAUTH_SIGNUP audited', async () => {
    const r = await authService.loginWithGoogle(profile as any, '3.3.3.3', 'UA');
    expect(repo.createWithGoogle).toHaveBeenCalledWith({ name: 'N', email: 'n@x.com', googleId: 'g1', avatarUrl: 'http://a' });
    expect(r.user.needsProfileCompletion).toBe(true);
    expect(uc.set).toHaveBeenCalledWith(expect.objectContaining({ needsProfileCompletion: true }));
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'OAUTH_SIGNUP', ip: '3.3.3.3', details: { provider: 'google' } }));
  });
  it('signup audit failure is reported', async () => {
    (auditLog as jest.Mock).mockRejectedValue(new Error('x'));
    await authService.loginWithGoogle(profile as any, 'ip', 'ua');
    await flush();
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('existing email, inactive -> ACCOUNT_DEACTIVATED', async () => {
    repo.findByEmail.mockResolvedValue({ ...dbUser, isActive: false });
    await expect(authService.loginWithGoogle(profile as any, 'ip', 'ua')).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
    expect(repo.createWithGoogle).not.toHaveBeenCalled();
  });
  it('existing email linked to a different google identity is blocked', async () => {
    repo.findByEmail.mockResolvedValue({ ...dbUser, googleId: 'other' });
    await expect(authService.loginWithGoogle(profile as any, 'ip', 'ua')).rejects.toMatchObject({ code: 'GOOGLE_ALREADY_LINKED_ELSEWHERE' });
    expect(repo.linkGoogleAccount).not.toHaveBeenCalled();
  });
});
