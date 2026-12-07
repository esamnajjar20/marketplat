import crypto from 'crypto';

const tx: any = {
  passwordResetToken: { updateMany: jest.fn() },
  emailVerificationToken: { updateMany: jest.fn() },
  user: { update: jest.fn(), findUnique: jest.fn() },
};
const prismaMock: any = {
  passwordResetToken: { findUnique: jest.fn(), deleteMany: jest.fn(), create: jest.fn() },
  emailVerificationToken: { findUnique: jest.fn(), deleteMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
  user: { findUnique: jest.fn(), update: jest.fn() },
  $transaction: jest.fn(),
};
jest.mock('../../src/config/prisma', () => ({ prisma: prismaMock }));
jest.mock('../../src/modules/identity/auth/auth.repository', () => ({ authRepository: { findByEmail: jest.fn() } }));
jest.mock('../../src/shared/auth/tokenStore', () => ({
  tokenStore: { deleteAllRefreshTokens: jest.fn(), clearLoginLockout: jest.fn() },
}));
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { invalidate: jest.fn() } }));
jest.mock('../../src/shared/audit/auditLog', () => ({
  auditLog: jest.fn(),
  AuditEvent: { EMAIL_VERIFIED: 'EMAIL_VERIFIED', LOGIN_SUCCESS: 'LOGIN_SUCCESS' },
}));
jest.mock('../../src/shared/email/emailService', () => ({
  emailService: { sendPasswordResetEmail: jest.fn(), sendVerificationEmail: jest.fn() },
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/utils/sleep', () => ({ sleep: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { authService } from '../../src/modules/identity/auth/auth.service';
import { authRepository } from '../../src/modules/identity/auth/auth.repository';
import { tokenStore } from '../../src/shared/auth/tokenStore';
import { userCache } from '../../src/shared/cache/userCache';
import { auditLog } from '../../src/shared/audit/auditLog';
import { emailService } from '../../src/shared/email/emailService';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { sleep } from '../../src/shared/utils/sleep';

const findByEmail = authRepository.findByEmail as jest.Mock;
const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const future = () => new Date(Date.now() + 3600_000);
const past = () => new Date(Date.now() - 1000);
const user = { id: 'u1', email: ' Test@Example.com ', isActive: true, emailVerified: false };

beforeEach(() => {
  jest.resetAllMocks();
  (auditLog as jest.Mock).mockResolvedValue(undefined);
  (userCache.invalidate as jest.Mock).mockResolvedValue(undefined);
  (tokenStore.deleteAllRefreshTokens as jest.Mock).mockResolvedValue(undefined);
  (tokenStore.clearLoginLockout as jest.Mock).mockResolvedValue(undefined);
  (emailService.sendPasswordResetEmail as jest.Mock).mockResolvedValue(undefined);
  (emailService.sendVerificationEmail as jest.Mock).mockResolvedValue(undefined);
  (sleep as jest.Mock).mockResolvedValue(undefined);
  prismaMock.$transaction.mockImplementation(async (arg: any) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg)));
  tx.passwordResetToken.updateMany.mockResolvedValue({ count: 1 });
  tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 });
  tx.user.update.mockResolvedValue({});
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 });
});

describe('verifyEmailViaGoogle', () => {
  it('unknown email -> GOOGLE_VERIFY_USER_NOT_FOUND', async () => {
    findByEmail.mockResolvedValue(null);
    await expect(authService.verifyEmailViaGoogle('a@b.c')).rejects.toMatchObject({ code: 'GOOGLE_VERIFY_USER_NOT_FOUND' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
  it('deactivated -> ACCOUNT_DEACTIVATED', async () => {
    findByEmail.mockResolvedValue({ ...user, isActive: false });
    await expect(authService.verifyEmailViaGoogle('a@b.c')).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });
  it('already verified -> no writes', async () => {
    findByEmail.mockResolvedValue({ ...user, emailVerified: true });
    await expect(authService.verifyEmailViaGoogle('a@b.c')).resolves.toEqual({ alreadyVerified: true });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(userCache.invalidate).not.toHaveBeenCalled();
  });
  it('verifies, burns pending tokens, invalidates cache, audits with provider google', async () => {
    findByEmail.mockResolvedValue(user);
    await expect(authService.verifyEmailViaGoogle('a@b.c')).resolves.toEqual({ alreadyVerified: false });
    expect(prismaMock.emailVerificationToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', used: false }, data: { used: true } });
    expect(prismaMock.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { emailVerified: true, emailVerifiedAt: expect.any(Date) } });
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'EMAIL_VERIFIED', userId: 'u1', details: { provider: 'google' } }));
  });
  it('audit failure is reported in background, not thrown', async () => {
    findByEmail.mockResolvedValue(user);
    (auditLog as jest.Mock).mockRejectedValue(new Error('audit'));
    await expect(authService.verifyEmailViaGoogle('a@b.c')).resolves.toEqual({ alreadyVerified: false });
    await new Promise(r => setImmediate(r));
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('transaction failure propagates and skips cache invalidation', async () => {
    findByEmail.mockResolvedValue(user);
    prismaMock.$transaction.mockRejectedValue(new Error('db'));
    await expect(authService.verifyEmailViaGoogle('a@b.c')).rejects.toThrow('db');
    expect(userCache.invalidate).not.toHaveBeenCalled();
  });
});

describe('issueResetTokenViaGoogle', () => {
  it.each([[null], [{ ...user, isActive: false }]])('null for %p without writes', async u => {
    findByEmail.mockResolvedValue(u);
    await expect(authService.issueResetTokenViaGoogle('a@b.c')).resolves.toBeNull();
    expect(prismaMock.passwordResetToken.create).not.toHaveBeenCalled();
  });
  it('returns a 64-hex raw token and stores only its sha256', async () => {
    findByEmail.mockResolvedValue(user);
    const token = await authService.issueResetTokenViaGoogle('a@b.c');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(prismaMock.passwordResetToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', used: false } });
    const data = prismaMock.passwordResetToken.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ token: null, tokenHash: sha(token!), userId: 'u1' });
    const ttl = data.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(3590_000);
    expect(ttl).toBeLessThanOrEqual(3600_000);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ details: { action: 'password_reset_via_google', provider: 'google' } }));
  });
  it('tokens are unique', async () => {
    findByEmail.mockResolvedValue(user);
    expect(await authService.issueResetTokenViaGoogle('a')).not.toBe(await authService.issueResetTokenViaGoogle('a'));
  });
});

describe('forgotPassword', () => {
  it.each([[null], [{ ...user, isActive: false }]])('silent no-op for %p and still waits the timing floor', async u => {
    findByEmail.mockResolvedValue(u);
    await expect(authService.forgotPassword('a@b.c')).resolves.toBeUndefined();
    expect(prismaMock.passwordResetToken.create).not.toHaveBeenCalled();
    expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(sleep).toHaveBeenCalledTimes(1);
    const ms = (sleep as jest.Mock).mock.calls[0][0];
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(700);
  });
  it('creates a hashed token, emails the raw token and pads to the floor', async () => {
    findByEmail.mockResolvedValue(user);
    await authService.forgotPassword('a@b.c');
    const data = prismaMock.passwordResetToken.create.mock.calls[0][0].data;
    const [to, raw] = (emailService.sendPasswordResetEmail as jest.Mock).mock.calls[0];
    expect(to).toBe(user.email);
    expect(data.tokenHash).toBe(sha(raw));
    expect(raw).not.toBe(data.tokenHash);
    expect(sleep).toHaveBeenCalledTimes(1);
  });
  it('does not sleep when the work already took longer than the floor', async () => {
    findByEmail.mockResolvedValue(user);
    const realNow = Date.now;
    let calls = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + (calls++ === 0 ? 0 : 5000));
    try {
      await authService.forgotPassword('a@b.c');
    } finally {
      (Date.now as jest.Mock).mockRestore();
    }
    expect(sleep).not.toHaveBeenCalled();
  });
  it('email send failure does not fail the request', async () => {
    findByEmail.mockResolvedValue(user);
    (emailService.sendPasswordResetEmail as jest.Mock).mockRejectedValue(new Error('smtp'));
    await expect(authService.forgotPassword('a@b.c')).resolves.toBeUndefined();
    await new Promise(r => setImmediate(r));
  });
});

describe('resetPassword', () => {
  const rec = (over: any = {}) => ({ id: 'r1', userId: 'u1', used: false, expiresAt: future(), user, ...over });
  const run = () => authService.resetPassword('tok', 'N3w-Passw0rd!');

  it('looks up by hash first, then falls back to the legacy plaintext token', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(rec());
    await run();
    expect(prismaMock.passwordResetToken.findUnique).toHaveBeenNthCalledWith(1, { where: { tokenHash: sha('tok') }, include: { user: true } });
    expect(prismaMock.passwordResetToken.findUnique).toHaveBeenNthCalledWith(2, { where: { token: 'tok' }, include: { user: true } });
  });
  it('does not hit the legacy lookup when the hashed row exists', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    await run();
    expect(prismaMock.passwordResetToken.findUnique).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['missing', null],
    ['inactive user', rec({ user: { ...user, isActive: false } })],
    ['expired', rec({ expiresAt: past() })],
    ['used', rec({ used: true })],
  ])('rejects %s with INVALID_RESET_TOKEN before touching sessions', async (_n, r) => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(r);
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_RESET_TOKEN' });
    expect(tokenStore.deleteAllRefreshTokens).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
  it('success: revokes all sessions, claims token, stores a bcrypt hash, invalidates cache, lifts lockout for the normalised email', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    await run();
    expect(tokenStore.deleteAllRefreshTokens).toHaveBeenCalledWith('u1');
    expect(tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', used: false, expiresAt: { gt: expect.any(Date) } },
      data: { used: true, token: null, tokenHash: sha('tok') },
    });
    const upd = tx.user.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 'u1' });
    expect(upd.data.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(upd.data.passwordHash).not.toContain('N3w-Passw0rd!');
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
    expect(tokenStore.clearLoginLockout).toHaveBeenCalledWith('test@example.com');
  }, 20000);
  it('lost race on the claim (count 0) -> INVALID_RESET_TOKEN and password unchanged', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    tx.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_RESET_TOKEN' });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(userCache.invalidate).not.toHaveBeenCalled();
  }, 20000);
  it('lockout-clear failure does not fail the reset', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    (tokenStore.clearLoginLockout as jest.Mock).mockRejectedValue(new Error('redis'));
    await expect(run()).resolves.toBeUndefined();
  }, 20000);
  it('non-Error lockout failure is also tolerated', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    (tokenStore.clearLoginLockout as jest.Mock).mockRejectedValue('str');
    await expect(run()).resolves.toBeUndefined();
  }, 20000);
  it('session revoke failure aborts before any DB write', async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(rec());
    (tokenStore.deleteAllRefreshTokens as jest.Mock).mockRejectedValue(new Error('redis'));
    await expect(run()).rejects.toThrow('redis');
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  }, 20000);
});

describe('verifyEmail', () => {
  const rec = (over: any = {}) => ({ id: 'v1', userId: 'u1', used: false, expiresAt: future(), user, ...over });
  const run = () => authService.verifyEmail('tok');

  it('missing token record -> INVALID_VERIFICATION_TOKEN (hash then legacy lookup)', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(null);
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_TOKEN' });
    expect(prismaMock.emailVerificationToken.findUnique).toHaveBeenCalledTimes(2);
    expect(prismaMock.emailVerificationToken.findUnique).toHaveBeenNthCalledWith(1, { where: { tokenHash: sha('tok') }, include: { user: true } });
  });
  it('legacy plaintext row works', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(rec());
    await run();
    expect(tx.user.update).toHaveBeenCalled();
  });
  it('already-verified user returns quietly even with an expired or used token', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(rec({ used: true, expiresAt: past(), user: { ...user, emailVerified: true } }));
    await expect(run()).resolves.toBeUndefined();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
  it.each([
    ['expired', rec({ expiresAt: past() })],
    ['used', rec({ used: true })],
    ['inactive', rec({ user: { ...user, isActive: false } })],
  ])('rejects %s', async (_n, r) => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(r);
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_TOKEN' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
  it('success: claims by hash, marks user verified, invalidates cache, audits', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(rec());
    await run();
    expect(tx.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'v1', used: false, expiresAt: { gt: expect.any(Date) } },
      data: { used: true, token: null, tokenHash: sha('tok') },
    });
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { emailVerified: true, emailVerifiedAt: expect.any(Date) } });
    expect(userCache.invalidate).toHaveBeenCalledWith('u1');
    expect(auditLog).toHaveBeenCalledWith({ event: 'EMAIL_VERIFIED', userId: 'u1' });
  });
  it('lost claim but user got verified by the winner -> success without a second update', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(rec());
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 });
    tx.user.findUnique.mockResolvedValue({ emailVerified: true });
    await expect(run()).resolves.toBeUndefined();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
  it.each([[{ emailVerified: false }], [null]])('lost claim and user not verified (%p) -> invalid token', async latest => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(rec());
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 });
    tx.user.findUnique.mockResolvedValue(latest);
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_TOKEN' });
    expect(tx.user.update).not.toHaveBeenCalled();
  });
  it('audit failure is reported in background only', async () => {
    prismaMock.emailVerificationToken.findUnique.mockResolvedValue(rec());
    (auditLog as jest.Mock).mockRejectedValue(new Error('audit'));
    await expect(run()).resolves.toBeUndefined();
    await new Promise(r => setImmediate(r));
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
});

describe('resendVerification', () => {
  it('unknown user -> USER_NOT_FOUND', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(authService.resendVerification('u1')).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
  });
  it('inactive -> ACCOUNT_DEACTIVATED', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...user, isActive: false });
    await expect(authService.resendVerification('u1')).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });
  it('already verified -> EMAIL_ALREADY_VERIFIED, nothing sent', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...user, emailVerified: true });
    await expect(authService.resendVerification('u1')).rejects.toMatchObject({ code: 'EMAIL_ALREADY_VERIFIED' });
    expect(emailService.sendVerificationEmail).not.toHaveBeenCalled();
  });
  it('clears old unused tokens, stores a 24h hashed token and emails the raw one', async () => {
    prismaMock.user.findUnique.mockResolvedValue(user);
    await authService.resendVerification('u1');
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { id: true, email: true, emailVerified: true, isActive: true } });
    expect(prismaMock.emailVerificationToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', used: false } });
    const data = prismaMock.emailVerificationToken.create.mock.calls[0][0].data;
    const [to, raw] = (emailService.sendVerificationEmail as jest.Mock).mock.calls[0];
    expect(to).toBe(user.email);
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    expect(data).toMatchObject({ token: null, tokenHash: sha(raw), userId: 'u1' });
    const ttl = data.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(86_390_000);
    expect(ttl).toBeLessThanOrEqual(86_400_000);
  });
  it('email failure propagates (user sees the error)', async () => {
    prismaMock.user.findUnique.mockResolvedValue(user);
    (emailService.sendVerificationEmail as jest.Mock).mockRejectedValue(new Error('smtp'));
    await expect(authService.resendVerification('u1')).rejects.toThrow('smtp');
  });
});
