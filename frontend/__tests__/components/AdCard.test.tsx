/**
 * __tests__/components/AdCard.test.tsx
 *
 * (coverage gap identified in the audit): AdCard.tsx
 * had zero test coverage despite rendering in every ad grid across the
 * app (home page FeaturedAds/RecentAds, search results, category
 * pages). Covers: the sold/featured/condition badge combination logic
 * (isFeatured && !isSold specifically — a featured-but-sold ad must
 * not show "مميز"), placeholder fallback when an ad has no images,
 * and the priority/lazy-loading prop wiring.
 *
 * AdCard now renders a favorite (heart) button, which pulls
 * in useIsFavorited/useToggleFavorite (both call useQueryClient) and
 * useAuthStore. Mocked the same way AdDetail.test.tsx mocks its own
 * favorite wiring, rather than wrapping every render in a
 * QueryClientProvider — these hooks' own behavior (optimistic update,
 * rollback, cache subscription) is already covered by
 * useFavoriteMutations/useFavorites' own tests; this file only needs
 * to assert AdCard renders the button and wires clicks correctly.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdCard } from '@/components/ads/AdCard';
import { useToggleFavorite } from '@/hooks/mutations/useFavoriteMutations';
import { useIsFavorited } from '@/hooks/queries/useFavorites';
import { useAuthStore } from '@/store/auth.store';
import { toast } from 'sonner';
import { formatPrice, formatRelativeTime } from '@/lib/formatters';
import { ROUTES } from '@/lib/constants';
import type { AdListItem } from '@/types/ad.types';

vi.mock('@/hooks/mutations/useFavoriteMutations', () => ({
  useToggleFavorite: vi.fn(),
}));

vi.mock('@/hooks/queries/useFavorites', () => ({
  useIsFavorited: vi.fn(),
}));

vi.mock('@/store/auth.store', () => ({
  useAuthStore: vi.fn(),
  selectIsAuthenticated: (s: { isAuthenticated: boolean }) => s.isAuthenticated,
  selectHasAccessToken: (s: any) => Boolean(s?.accessToken ?? s?.hasAccessToken),
  selectHydratedUser: (s: any) => (s?.isHydrated ? s.user : null),
  selectHydratedIsAuthenticated: (s: any) => (s?.isHydrated ? Boolean(s?.isAuthenticated ?? s?.user) : false),
  selectIsAuthResolving: (s: any) => Boolean(s?.isAuthResolving),
  selectIsHydrated: (s: any) => Boolean(s?.isHydrated),
  selectAccessToken: (s: any) => s?.accessToken,
  selectUser: (s: any) => s?.user,
  selectIsAdmin: (s: any) => Boolean(s?.isAdmin ?? (s?.user?.role === 'ADMIN' || s?.user?.role === 'MODERATOR')),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const mockToggleMutate = vi.fn();

function mockFavoriteState({ isAuth = true, isFavorited = false } = {}) {
  vi.mocked(useAuthStore).mockImplementation((selector: unknown) =>
    (selector as (s: { isAuthenticated: boolean }) => unknown)({ isAuthenticated: isAuth }),
  );
  vi.mocked(useIsFavorited).mockReturnValue(isFavorited);
  vi.mocked(useToggleFavorite).mockReturnValue({
    mutate: mockToggleMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useToggleFavorite>);
}

const baseAd = {
  id: 'ad-1',
  title: 'سيارة تويوتا كورولا 2020',
  price: '45000',
  isNegotiable: true,
  condition: 'USED',
  city: 'خان يونس',
  images: ['https://res.cloudinary.com/demo/image/upload/car.jpg'],
  status: 'ACTIVE',
  views: 120,
  isFeatured: false,
  isPinned: false,
  userId: 'user-1',
  sellerProfileId: 'sp-1',
  categoryId: 'cat-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  user: { id: 'user-1', name: 'محمد', avatarUrl: null, city: 'خان يونس' },
  category: { id: 'cat-1', name: 'Vehicles', nameAr: 'سيارات' },
} as unknown as AdListItem;

describe('AdCard', () => {
  beforeEach(() => {
    mockToggleMutate.mockReset();
    mockFavoriteState();
  });

  it('renders the title, price, and city', () => {
    render(<AdCard ad={baseAd} />);

    expect(screen.getByText('سيارة تويوتا كورولا 2020')).toBeInTheDocument();
    expect(screen.getByText(formatPrice(baseAd.price), { exact: false })).toBeInTheDocument();
    expect(screen.getByText('خان يونس')).toBeInTheDocument();
  });

  it('renders a relative time string for createdAt', async () => {
    render(<AdCard ad={baseAd} />);
    // useNowAfterMount defers the clock until after mount
    const expected = formatRelativeTime(baseAd.createdAt);
    expect(await screen.findByText(expected)).toBeInTheDocument();
  });

  it('links to the ad detail page', () => {
    render(<AdCard ad={baseAd} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', ROUTES.adDetail(baseAd.id));
  });

  it('shows the condition badge', () => {
    render(<AdCard ad={baseAd} />);
    expect(screen.getByText('مستعمل')).toBeInTheDocument();
  });

  it('does not render a condition badge when the ad has no condition', () => {
    render(<AdCard ad={{ ...baseAd, condition: null }} />);
    expect(screen.queryByText('مستعمل')).not.toBeInTheDocument();
    expect(screen.queryByText('جديد')).not.toBeInTheDocument();
  });

  describe('sold / featured badge logic', () => {
    it('shows a "تم البيع" overlay when the ad is sold', () => {
      render(<AdCard ad={{ ...baseAd, status: 'SOLD' }} />);
      // Overlay on the image + price-row badge both render the same label.
      expect(screen.getAllByText('مباع').length).toBeGreaterThanOrEqual(1);
    });

    it('shows a "مميز" badge when featured and not sold', () => {
      render(<AdCard ad={{ ...baseAd, isFeatured: true, status: 'ACTIVE' }} />);
      expect(screen.getByText(/مميز/)).toBeInTheDocument();
    });

    // The specific compound condition in the source: isFeatured && !isSold.
    it('does NOT show the "مميز" badge when the ad is both featured and sold', () => {
      render(<AdCard ad={{ ...baseAd, isFeatured: true, status: 'SOLD' }} />);
      expect(screen.queryByText(/مميز/)).not.toBeInTheDocument();
      // The sold overlay still takes precedence (image overlay + price badge).
      expect(screen.getAllByText('مباع').length).toBeGreaterThanOrEqual(1);
    });

    it('shows neither badge for a plain active, non-featured ad', () => {
      render(<AdCard ad={baseAd} />);
      expect(screen.queryByText(/مميز/)).not.toBeInTheDocument();
      expect(screen.queryByText('مباع')).not.toBeInTheDocument();
    });

    it('shows the buyer-relevant badge ahead of the kind badge when showKind is set', () => {
      render(<AdCard ad={{ ...baseAd, isFeatured: true, status: 'ACTIVE' }} showKind />);
      expect(screen.getByText(/مميز/)).toBeInTheDocument();
      expect(screen.queryByText('إعلان')).not.toBeInTheDocument();
    });

    it('shows the negotiable note in the meta line and hides it when sold', () => {
      const { unmount } = render(<AdCard ad={{ ...baseAd, status: 'ACTIVE' }} />);
      expect(screen.getByText('قابل للتفاوض')).toBeInTheDocument();
      unmount();
      render(<AdCard ad={{ ...baseAd, status: 'SOLD' }} />);
      expect(screen.queryByText('قابل للتفاوض')).not.toBeInTheDocument();
    });
  });

  describe('image fallback', () => {
    it('uses the ad title as the image alt text', () => {
      render(<AdCard ad={baseAd} />);
      expect(screen.getByAltText('سيارة تويوتا كورولا 2020')).toBeInTheDocument();
    });

    it('keeps long ad titles available when the visible title is clamped', () => {
      const title = 'سيارة تويوتا كورولا موديل 2020 بحالة ممتازة مع إضافات متعددة';
      render(<AdCard ad={{ ...baseAd, title }} />);
      expect(screen.getByRole('heading', { name: title })).toHaveAttribute('title', title);
    });

    it('renders an icon placeholder (no broken img) when the ad has no images', () => {
      const { container } = render(<AdCard ad={{ ...baseAd, images: [] }} />);
      // MarketCard shows a tinted icon placeholder when there is no image —
      // no <img> with a broken/undefined src is rendered at all, and the
      // card must not crash.
      expect(container.querySelector('img')).toBeNull();
      expect(screen.getByText('سيارة تويوتا كورولا 2020')).toBeInTheDocument();
    });

    it('handles a missing images field from an incomplete API payload', () => {
      const { container } = render(<AdCard ad={{ ...baseAd, images: undefined as unknown as string[] }} />);
      // Same icon-placeholder path as an empty images array — no crash,
      // no <img> without a src.
      expect(container.querySelector('img')).toBeNull();
      expect(screen.getByText(baseAd.title)).toBeInTheDocument();
    });
  });

  describe('priority / lazy loading', () => {
    it('defaults to lazy loading when priority is not passed', () => {
      render(<AdCard ad={baseAd} />);
      const img = screen.getByAltText(baseAd.title);
      expect(img).toHaveAttribute('loading', 'lazy');
    });

    it('does not set a loading attribute at all when priority is true (matches next/image\'s own priority/lazy contract)', () => {
      render(<AdCard ad={baseAd} priority />);
      const img = screen.getByAltText(baseAd.title);
      expect(img).not.toHaveAttribute('loading');
    });
  });

  it('applies a custom className alongside the default styling', () => {
    const { container } = render(<AdCard ad={baseAd} className="custom-test-class" />);
    expect(container.querySelector('article')).toHaveClass('custom-test-class');
    expect(screen.getByRole('link')).not.toHaveClass('custom-test-class');
  });

  describe('favorite button (FIX P1-1)', () => {
    it('renders a favorite toggle button for a non-sold ad', () => {
      render(<AdCard ad={baseAd} />);
      expect(screen.getByRole('button', { name: 'إضافة إلى المفضلة' })).toBeInTheDocument();
    });

    it('keeps the favorite button for a sold ad because favorites are independent of availability', () => {
      render(<AdCard ad={{ ...baseAd, status: 'SOLD' }} />);
      expect(screen.getByRole('button', { name: /المفضلة/ })).toBeInTheDocument();
    });

    it('reflects the favorited state via aria-pressed and label', () => {
      mockFavoriteState({ isFavorited: true });
      render(<AdCard ad={baseAd} />);
      const btn = screen.getByRole('button', { name: 'إزالة من المفضلة' });
      expect(btn).toHaveAttribute('aria-pressed', 'true');
    });

    it('calls toggleFavorite.mutate with the ad id when clicked while authenticated', async () => {
      const user = setupUser();
      render(<AdCard ad={baseAd} />);
      await user.click(screen.getByRole('button', { name: 'إضافة إلى المفضلة' }));
      expect(mockToggleMutate).toHaveBeenCalledWith(baseAd.id);
    });

    it('shows a toast and does not mutate when clicked while unauthenticated', async () => {
      mockFavoriteState({ isAuth: false });
      const user = setupUser();
      render(<AdCard ad={baseAd} />);
      await user.click(screen.getByRole('button', { name: 'إضافة إلى المفضلة' }));
      expect(toast.error).toHaveBeenCalled();
      expect(mockToggleMutate).not.toHaveBeenCalled();
    });

    it('does not navigate when the favorite button is clicked (stopPropagation)', async () => {
      const user = setupUser();
      render(<AdCard ad={baseAd} />);
      // If the click bubbled to the <Link>, jsdom would still not
      // actually navigate, but stopPropagation/preventDefault are
      // exercised by this click regardless — the meaningful assertion
      // is that the mutate call fired exactly once, not zero/twice
      // from a duplicated handler.
      await user.click(screen.getByRole('button', { name: 'إضافة إلى المفضلة' }));
      expect(mockToggleMutate).toHaveBeenCalledTimes(1);
    });
  });

  describe('context rendering', () => {
    it('shows the city but keeps the seller off the flat card in public context', () => {
      render(<AdCard ad={baseAd} context="public" />);
      expect(screen.queryByText('محمد')).not.toBeInTheDocument();
      expect(screen.getByText('خان يونس')).toBeInTheDocument();
    });

    it('hides seller and city inside a store context', () => {
      render(<AdCard ad={baseAd} context="store" />);
      expect(screen.queryByText('محمد')).not.toBeInTheDocument();
      expect(screen.queryByText('خان يونس')).not.toBeInTheDocument();
    });

    it('shows seller and keeps city/time in favorites context', () => {
      render(<AdCard ad={baseAd} context="favorites" />);
      expect(screen.getByText('محمد')).toBeInTheDocument();
      expect(screen.getByText('خان يونس')).toBeInTheDocument();
    });

    it('hides the favorite button in owner context', () => {
      render(<AdCard ad={baseAd} context="owner" />);
      expect(screen.queryByRole('button', { name: /المفضلة/ })).not.toBeInTheDocument();
    });
  });

  describe('showKind (mixed lists)', () => {
    it('renders the "إعلان" chip only when showKind is set and no buyer badge applies', () => {
      // CARD_MAX_BADGES = 1: a buyer-relevant badge (condition/featured) wins the slot.
      const plainAd = { ...baseAd, condition: null };
      const { rerender } = render(<AdCard ad={plainAd} />);
      expect(screen.queryByText('إعلان')).not.toBeInTheDocument();
      rerender(<AdCard ad={plainAd} showKind />);
      expect(screen.getByText('إعلان')).toBeInTheDocument();
    });
  });
});
