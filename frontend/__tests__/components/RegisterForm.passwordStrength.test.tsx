/**
 * __tests__/components/RegisterForm.passwordStrength.test.tsx
 *
 * Covers REG-PW-02 (round 2, approved): the live password-strength
 * meter under the password field — hidden until the user types, then
 * a 4-segment meter + label that follow the score.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { RegisterForm } from '@/components/auth/RegisterForm';

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock('@/hooks/mutations/useAuthMutations', () => ({
  useRegister: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/components/auth/TurnstileWidget', () => ({
  TurnstileWidget: () => null,
  isTurnstileEnabled: false,
}));

vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));

vi.mock('@/components/auth/GoogleAuthButton', () => ({
  GoogleAuthButton: () => null,
}));

function passwordInput(): HTMLElement {
  return document.getElementById('password') as HTMLElement;
}

describe('RegisterForm — password strength meter (REG-PW-02)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is hidden before typing', () => {
    render(<RegisterForm />);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });

  it('shows weak for a short simple password', async () => {
    const user = setupUser();
    render(<RegisterForm />);
    await user.type(passwordInput(), 'abc');
    const meter = screen.getByRole('meter', { name: 'قوة كلمة المرور' });
    expect(meter).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText(/ضعيفة/)).toBeInTheDocument();
  });

  it('shows strong for a long mixed password', async () => {
    const user = setupUser();
    render(<RegisterForm />);
    await user.type(passwordInput(), 'Abcdefgh1234!@');
    const meter = screen.getByRole('meter', { name: 'قوة كلمة المرور' });
    expect(meter).toHaveAttribute('aria-valuenow', '4');
    expect(screen.getByText(/قوية/)).toBeInTheDocument();
  });

  it('updates as the password changes', async () => {
    const user = setupUser();
    render(<RegisterForm />);
    await user.type(passwordInput(), 'abcdefgh');
    expect(screen.getByText(/ضعيفة/)).toBeInTheDocument();
    await user.type(passwordInput(), '1234!XYZ');
    expect(screen.getByText(/قوية/)).toBeInTheDocument();
  });
});
