import { authService } from '../../src/modules/identity/auth/auth.service';
import { authRepository } from '../../src/modules/identity/auth/auth.repository';
import { hashPassword } from '../../src/shared/auth/hash';
import { tokenStore } from '../../src/shared/auth/tokenStore';
import { userCache } from '../../src/shared/cache/userCache';
import { UnauthorizedError } from '../../src/shared/errors/UnauthorizedError';
import { TooManyRequestsError } from '../../src/shared/errors/TooManyRequestsError';

jest.mock('../../src/modules/identity/auth/auth.repository');
jest.mock('../../src/shared/auth/tokenStore');
jest.mock('../../src/shared/cache/userCache');
jest.mock('../../src/shared/audit/auditLog', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
  AuditEvent: { LOGIN_FAILED: 'LOGIN_FAILED', LOGIN_SUCCESS: 'LOGIN_SUCCESS' },
}));
jest.mock('../../src/shared/auth/securityAlert', () => ({
  sendSecurityAlert: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const mockUser = {
  id: 'user-123',
  name: 'Test User',
  email: 'test@example.com',
  passwordHash: '',
  role: 'USER' as const,
  phone: null,
  city: null,
  bio: null,
  avatarUrl: null,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('AuthService.login — account-lockout branches', () => {
  beforeAll(async () => {
    mockUser.passwordHash = await hashPassword('password123');
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (tokenStore.isAccountLocked as jest.Mock).mockResolvedValue(false);
    (tokenStore.getIpStats as jest.Mock).mockResolvedValue({ attempts: 0, distinctEmails: 0 });
    (tokenStore.clearFailedLogins as jest.Mock).mockResolvedValue(undefined);
    (tokenStore.saveRefreshToken as jest.Mock).mockResolvedValue(undefined);
    (userCache.set as jest.Mock).mockResolvedValue(undefined);
    (userCache.invalidate as jest.Mock).mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('locks the account after the 5th failed attempt against a non-existent user', async () => {
    (authRepository.findByEmail as jest.Mock).mockResolvedValue(null);
    (tokenStore.incrementFailedLogins as jest.Mock).mockResolvedValue({
      emailAttempts: 5,
      attempts: 5,
      distinctEmails: 1,
    });
    (tokenStore.lockAccount as jest.Mock).mockResolvedValue(undefined);

    await expect(
      authService.login({ email: 'nobody@example.com', password: 'whatever' }, '1.2.3.4', 'ua')
    ).rejects.toThrow('Account temporarily locked. Try again in 30 minutes');

    expect(tokenStore.lockAccount).toHaveBeenCalledWith('nobody@example.com', 30 * 60);
  });

  it('does not lock the account below the 5th failed attempt against a non-existent user', async () => {
    (authRepository.findByEmail as jest.Mock).mockResolvedValue(null);
    (tokenStore.incrementFailedLogins as jest.Mock).mockResolvedValue({
      emailAttempts: 3,
      attempts: 3,
      distinctEmails: 1,
    });

    await expect(
      authService.login({ email: 'nobody@example.com', password: 'whatever' }, '1.2.3.4', 'ua')
    ).rejects.toThrow(UnauthorizedError);

    expect(tokenStore.lockAccount).not.toHaveBeenCalled();
  });

  it('locks the account and sends a security alert after the 5th wrong-password attempt', async () => {
    (authRepository.findByEmail as jest.Mock).mockResolvedValue(mockUser);
    (tokenStore.incrementFailedLogins as jest.Mock).mockResolvedValue({
      emailAttempts: 5,
      attempts: 5,
      distinctEmails: 1,
    });
    (tokenStore.lockAccount as jest.Mock).mockResolvedValue(undefined);
    const { sendSecurityAlert } = require('../../src/shared/auth/securityAlert');

    await expect(
      authService.login({ email: mockUser.email, password: 'wrong-password' }, '1.2.3.4', 'ua')
    ).rejects.toThrow(TooManyRequestsError);

    expect(tokenStore.lockAccount).toHaveBeenCalledWith(mockUser.email, 30 * 60);
    expect(sendSecurityAlert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: mockUser.id, event: 'ACCOUNT_LOCKED' })
    );
  });

  it('does not lock the account below the 5th wrong-password attempt', async () => {
    (authRepository.findByEmail as jest.Mock).mockResolvedValue(mockUser);
    (tokenStore.incrementFailedLogins as jest.Mock).mockResolvedValue({
      emailAttempts: 2,
      attempts: 2,
      distinctEmails: 1,
    });

    await expect(
      authService.login({ email: mockUser.email, password: 'wrong-password' }, '1.2.3.4', 'ua')
    ).rejects.toThrow(UnauthorizedError);

    expect(tokenStore.lockAccount).not.toHaveBeenCalled();
  });

  it('clears failed-login counters on a successful login', async () => {
    (authRepository.findByEmail as jest.Mock).mockResolvedValue(mockUser);

    await authService.login({ email: mockUser.email, password: 'password123' }, '1.2.3.4', 'ua');

    expect(tokenStore.clearFailedLogins).toHaveBeenCalledWith(mockUser.email, '1.2.3.4');
  });
});
