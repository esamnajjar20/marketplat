import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ForYouMixedSection } from '@/components/home/ForYouMixedSection';

// Home feed + auth are the only data sources on the error branch.
vi.mock('@/hooks/queries/useHomeFeed', () => ({
  useHomeFeed: () => ({ data: undefined, isError: true, isLoading: false, refetch: vi.fn() }),
}));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel(false),
  selectIsAuthenticated: (s: unknown) => s,
}));

describe('ForYouMixedSection (homepage)', () => {
  it('surfaces the feed error with a retry control', async () => {
    render(<ForYouMixedSection />);
    expect(await screen.findByText('تعذّر تحميل الاقتراحات')).toBeInTheDocument();
    // [w1] error state offers a retry affordance (shared Button, not a raw <button>).
    expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeInTheDocument();
  });
});
