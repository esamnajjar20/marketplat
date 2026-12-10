/**
 * __tests__/components/RegisterForm.schemaLoading.test.tsx
 *
 * Covers REG-UX-01: while the validation schema chunk is still
 * loading (the TBT-REGISTER-01 deferred import), the submit button
 * shows a loading state ("جارٍ التجهيز...") instead of being silently
 * disabled. Once the schema arrives the button returns to its normal
 * label and stays disabled until the form is valid.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { RegisterForm } from '@/components/auth/RegisterForm';

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => null }),
}));

const mockRegister = vi.fn();
vi.mock('@/hooks/mutations/useAuthMutations', () => ({
  useRegister: () => ({ mutate: mockRegister, isPending: false }),
}));

vi.mock('@/components/auth/TurnstileWidget', () => ({
  TurnstileWidget: () => null,
  isTurnstileEnabled: false,
}));

vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));

vi.mock('@/components/auth/GoogleAuthButton', () => ({
  GoogleAuthButton: () => null,
}));

describe('RegisterForm — schema-loading submit state (REG-UX-01)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a preparing state on the submit button while the schema loads, then the normal label', async () => {
    render(<RegisterForm />);
    const button = screen.getByRole('button', { name: /جارٍ التجهيز/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('data-loading', 'true');

    // The deferred import resolves via requestIdleCallback / the 4s
    // setTimeout fallback — wait for the real thing (real timers).
    await waitFor(
      () => {
        const ready = screen.getByRole('button', { name: 'إنشاء الحساب' });
        expect(ready).not.toHaveAttribute('data-loading', 'true');
      },
      { timeout: 10_000 },
    );
    // Form is still empty, so the button remains disabled — but now by
    // validation, not by the schema load.
    expect(screen.getByRole('button', { name: 'إنشاء الحساب' })).toBeDisabled();
  }, 15_000);
});
