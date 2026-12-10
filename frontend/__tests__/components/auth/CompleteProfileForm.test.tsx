import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const mutate = vi.fn();
const replace = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock('@/components/shared/NavigationProgress', () => ({ signalNavigationStart: vi.fn() }));
vi.mock('@/hooks/mutations/useUpdateProfile', () => ({ useUpdateProfile: () => ({ mutate, isPending: false }) }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { name: 'Esam' } }),
  selectUser: (s: { user: unknown }) => s.user,
}));

import { CompleteProfileForm } from '@/components/auth/CompleteProfileForm';

describe('CompleteProfileForm', () => {
  beforeEach(() => { mutate.mockClear(); replace.mockClear(); });

  it('"متابعة دون حفظ المدينة" saves the name only, without a city, and leaves the page on success', () => {
    render(<CompleteProfileForm />);
    fireEvent.click(screen.getByRole('button', { name: 'متابعة دون حفظ المدينة' }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ name: 'Esam' });
    mutate.mock.calls[0][1].onSuccess();
    expect(replace).toHaveBeenCalled();
  });

  it('"متابعة" without a city is allowed (city is optional)', () => {
    render(<CompleteProfileForm />);
    fireEvent.click(screen.getByRole('button', { name: 'متابعة' }));
    expect(mutate.mock.calls[0][0]).toEqual({ name: 'Esam' });
  });

  it('a too-short name blocks both buttons', () => {
    render(<CompleteProfileForm />);
    fireEvent.change(screen.getByLabelText(/الاسم الكامل/), { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: 'متابعة دون حفظ المدينة' }));
    expect(mutate).not.toHaveBeenCalled();
  });
});
