/**
 * __tests__/components/VerifyEmailClient.test.tsx
 *
 * Pins the token-driven state machine (idle → verifying → success/error)
 * and the accessibility announcements added with the state cards:
 * the state area is an aria-live="polite" region and the error message
 * itself carries role="alert".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { VerifyEmailClient } from '@/components/auth/VerifyEmailClient';
import { authApi } from '@/api/auth.api';

vi.mock('@/api/auth.api', () => ({
  authApi: { verifyEmail: vi.fn() },
}));

vi.mock('@/hooks/mutations/useAuthMutations', () => ({
  useResendVerification: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/store/auth.store', () => ({
  selectIsAuthenticated: (s: { isAuthenticated: boolean }) => s.isAuthenticated,
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ isAuthenticated: false }),
}));

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/verify-email',
}));

const mockVerifyEmail = vi.mocked(authApi.verifyEmail);

describe('VerifyEmailClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
  });

  it('shows the check-your-inbox state and fires no request when the URL has no token', () => {
    render(<VerifyEmailClient />);
    expect(screen.getByText(/افتح الرابط الذي أرسلناه/)).toBeInTheDocument();
    expect(mockVerifyEmail).not.toHaveBeenCalled();
  });

  it('verifies the token and announces success inside the live region', async () => {
    mockSearchParams = new URLSearchParams('token=abc123');
    mockVerifyEmail.mockResolvedValue({} as never);
    const { container } = render(<VerifyEmailClient />);

    expect(await screen.findByText('تم تأكيد بريدك الإلكتروني بنجاح')).toBeInTheDocument();
    expect(mockVerifyEmail).toHaveBeenCalledWith({ token: 'abc123' });
    // The state area must be a polite live region so the swap from the
    // spinner to the result is announced to screen readers.
    expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it('surfaces the error message with role=alert when verification fails', async () => {
    mockSearchParams = new URLSearchParams('token=expired');
    mockVerifyEmail.mockRejectedValue(new Error('bad token'));
    render(<VerifyEmailClient />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBeTruthy();
  });
});
