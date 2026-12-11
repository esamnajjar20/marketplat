/**
 * __tests__/components/SuggestionsPageClient.test.tsx
 *
 * Covers round-2 changes:
 *  - SUGGEST-ERR-01: when the recommendations request and every
 *    per-type fallback fail, the page shows an error-toned EmptyState
 *    with a retry that refetches every source (was: the misleading
 *    "لا اقتراحات حالياً" empty copy).
 *  - FOR-YOU-GUEST-01: signed-out visitors on /for-you see a sign-in
 *    invitation banner (only for-you; not trending/suggestions).
 *  - The empty-state login CTA uses ROUTES.login.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SuggestionsPageClient } from '@/components/suggestions/SuggestionsPageClient';
import { useMixedRecommendations } from '@/hooks/queries/useRecommendations';
import { useAds } from '@/hooks/queries/useAds';
import { useProducts } from '@/hooks/queries/useProducts';
import { useServiceListings } from '@/hooks/queries/useServiceListings';
import { useBrowseCity } from '@/hooks/useBrowseCity';
import { useAuthStore } from '@/store/auth.store';
import { ROUTES } from '@/lib/constants';

vi.mock('@/hooks/queries/useRecommendations', () => ({
  useMixedRecommendations: vi.fn(),
}));
vi.mock('@/hooks/queries/useAds', () => ({ useAds: vi.fn() }));
vi.mock('@/hooks/queries/useProducts', () => ({ useProducts: vi.fn() }));
vi.mock('@/hooks/queries/useServiceListings', () => ({ useServiceListings: vi.fn() }));
vi.mock('@/hooks/useBrowseCity', () => ({ useBrowseCity: vi.fn() }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: vi.fn(),
  selectIsAuthenticated: (s: { isAuthenticated: boolean }) => s.isAuthenticated,
  selectIsHydrated: (s: { isHydrated: boolean }) => s.isHydrated,
}));

// Cards are irrelevant here — keep them inert.
vi.mock('@/components/ads/AdCard', () => ({ AdCard: () => null }));
vi.mock('@/components/stores/ProductCard', () => ({ ProductCard: () => null }));
vi.mock('@/components/services/ServiceListingCard', () => ({ ServiceListingCard: () => null }));

const emptyQuery = { data: undefined, isLoading: false, isError: false, isSuccess: true, refetch: vi.fn() };

function mockAuth({ isAuthenticated, isHydrated = true }: { isAuthenticated: boolean; isHydrated?: boolean }) {
  vi.mocked(useAuthStore).mockImplementation(
    (selector: (s: any) => unknown) =>
      selector({ isAuthenticated, isHydrated }),
  );
}

describe('SuggestionsPageClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useBrowseCity).mockReturnValue({ city: undefined, isReady: true } as never);
    vi.mocked(useAds).mockReturnValue({ ...emptyQuery, data: { items: [] } } as never);
    vi.mocked(useProducts).mockReturnValue({ ...emptyQuery, data: { items: [] } } as never);
    vi.mocked(useServiceListings).mockReturnValue({ ...emptyQuery, data: { items: [] } } as never);
  });

  it('starts recent listings in parallel with ranked recommendations on /for-you', () => {
    vi.mocked(useMixedRecommendations).mockReturnValue({ ...emptyQuery, isSuccess: false, isLoading: true } as never);
    mockAuth({ isAuthenticated: true });
    render(<SuggestionsPageClient mode="for-you" />);
    expect(useMixedRecommendations).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ enabled: true }));
    for (const hook of [useAds, useProducts, useServiceListings]) {
      expect(hook).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ enabled: true }));
    }
  });

  it('shows an error state with retry when recommendations and all fallbacks fail (SUGGEST-ERR-01)', async () => {
    const refetchMixed = vi.fn();
    vi.mocked(useMixedRecommendations).mockReturnValue({
      ...emptyQuery, isSuccess: false, isError: true, refetch: refetchMixed,
    } as never);
    const refetchAds = vi.fn();
    vi.mocked(useAds).mockReturnValue({ ...emptyQuery, isSuccess: false, isError: true, refetch: refetchAds } as never);
    vi.mocked(useProducts).mockReturnValue({ ...emptyQuery, isSuccess: false, isError: true } as never);
    vi.mocked(useServiceListings).mockReturnValue({ ...emptyQuery, isSuccess: false, isError: true } as never);
    mockAuth({ isAuthenticated: false });

    const user = setupUser();
    render(<SuggestionsPageClient mode="trending" />);
    expect(screen.getByText('تعذّر تحميل الاقتراحات')).toBeInTheDocument();
    expect(screen.queryByText('لا اقتراحات حالياً')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(refetchMixed).toHaveBeenCalled();
    expect(refetchAds).toHaveBeenCalled();
  });

  it('keeps the plain empty copy when sources succeed with no content', () => {
    vi.mocked(useMixedRecommendations).mockReturnValue({
      ...emptyQuery, data: { ads: [], products: [], services: [] },
    } as never);
    mockAuth({ isAuthenticated: true });
    render(<SuggestionsPageClient mode="trending" />);
    expect(screen.getByText('لا اقتراحات حالياً')).toBeInTheDocument();
  });

  it('links the empty-state CTA to ROUTES.login for non-trending guests', () => {
    vi.mocked(useMixedRecommendations).mockReturnValue({
      ...emptyQuery, data: { ads: [], products: [], services: [] },
    } as never);
    mockAuth({ isAuthenticated: true });
    render(<SuggestionsPageClient mode="suggestions" />);
    expect(screen.getByRole('link', { name: 'تسجيل الدخول' })).toHaveAttribute('href', ROUTES.login);
  });

  it('shows the guest sign-in banner on for-you only (FOR-YOU-GUEST-01)', () => {
    vi.mocked(useMixedRecommendations).mockReturnValue({
      ...emptyQuery, data: { ads: [], products: [], services: [] },
    } as never);
    mockAuth({ isAuthenticated: false });
    const { unmount } = render(<SuggestionsPageClient mode="for-you" />);
    expect(screen.getByText('سجّل دخولك لتخصيص هذه الصفحة لك')).toBeInTheDocument();
    unmount();
    render(<SuggestionsPageClient mode="trending" />);
    expect(screen.queryByText('سجّل دخولك لتخصيص هذه الصفحة لك')).not.toBeInTheDocument();
  });

  it('hides the guest banner for signed-in users on for-you', () => {
    vi.mocked(useMixedRecommendations).mockReturnValue({
      ...emptyQuery, data: { ads: [], products: [], services: [] },
    } as never);
    mockAuth({ isAuthenticated: true });
    render(<SuggestionsPageClient mode="for-you" />);
    expect(screen.queryByText('سجّل دخولك لتخصيص هذه الصفحة لك')).not.toBeInTheDocument();
  });
});
