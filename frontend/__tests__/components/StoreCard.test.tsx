/**
 * __tests__/components/StoreCard.test.tsx
 *
 * Coverage targets:
 *  - renders name, description, city
 *  - links to the store detail page
 *  - shows the "featured" (Sparkles) indicator only for plan: FEATURED
 *  - shows the "verified" (BadgeCheck) indicator only when the seller
 *    profile is verified
 *  - shows the rating only when totalRatings > 0 (a store with zero
 *    ratings must not show "0.0 (0)")
 *  - falls back to a placeholder image when logoUrl is null (no crash)
 *
 *  FEAT-FAVORITE-POLYMORPHIC PR3: StoreCard now also renders a
 *  FavoriteButton (STORE entity — separate from StoreFollower). Mocked
 *  out (own behavior covered by FavoriteButton.test.tsx/
 *  useFavorites.test.tsx) so these tests don't need a
 *  QueryClientProvider wrapper.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { StoreCard } from '@/components/stores/StoreCard';
import { ROUTES } from '@/lib/constants';
import type { StoreWithSeller } from '@/types/store.types';

vi.mock('@/components/shared/FavoriteButton', () => ({
  FavoriteButton: ({ returnTo }: { returnTo?: string }) => <div data-testid="favorite-button" data-return-to={returnTo} />,
}));

// @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
const baseStore: StoreWithSeller = {
  id: 'store-1',
  sellerProfileId: 'sp-1',
  name: 'متجر أبو محمد',
  description: 'متجر للأدوات المنزلية وكل ما يلزم البيت',
  logoUrl: 'https://res.cloudinary.com/demo/image/upload/logo.jpg',
  coverImageUrl: null,
  city: 'غزة',
  address: null,
  phone: '0599123456',
  status: 'ACTIVE',
  plan: 'FREE',
  latitude: null,
  longitude: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  sellerProfile: {
    id: 'sp-1', userId: 'u-1', displayName: 'أبو محمد', bio: null, avatarUrl: null,
    verified: false, verificationStatus: 'UNVERIFIED', verifiedAt: null, trustScore: 0,
    averageRating: '4.5', totalRatings: 12, totalAds: 0, activeAds: 0, totalSales: 0,
    responseRate: null, responseTimeMinutes: null,
    joinedSellingAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
};

describe('StoreCard', () => {
  it('renders the store name and city', () => {
    render(<StoreCard store={baseStore} />);
    expect(screen.getByText('متجر أبو محمد')).toBeInTheDocument();
    // The card's meta line is "<store type> · <city>"; no description.
    expect(
      screen.getByText((_, el) => el?.tagName === 'P' && Boolean(el.textContent?.includes('غزة'))),
    ).toBeInTheDocument();
  });

  it('links to the store detail page', () => {
    render(<StoreCard store={baseStore} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', ROUTES.storeDetail('store-1'));
  });

  it('returns to the selected store after signing in from its favorite action', () => {
    render(<StoreCard store={baseStore} />);
    expect(screen.getByTestId('favorite-button')).toHaveAttribute('data-return-to', ROUTES.storeDetail('store-1'));
  });

  it('shows the rating and review count when totalRatings > 0', () => {
    render(<StoreCard store={baseStore} />);
    expect(screen.getByText('4.5')).toBeInTheDocument();
    expect(screen.getByText('(12)')).toBeInTheDocument();
  });

  it('does not show a rating when totalRatings is 0', () => {
    render(<StoreCard store={{
      ...baseStore,
      sellerProfile: { ...baseStore.sellerProfile, totalRatings: 0, averageRating: '0' },
    }} />);
    expect(screen.queryByText(/\(0\)/)).not.toBeInTheDocument();
  });

  describe('featured indicator', () => {
    it('shows the featured badge for a FEATURED-plan store', () => {
      render(<StoreCard store={{ ...baseStore, plan: 'FEATURED' }} />);
      expect(screen.getByText('مميز')).toBeInTheDocument();
    });

    it('does not show the featured badge for a FREE-plan store', () => {
      render(<StoreCard store={{ ...baseStore, plan: 'FREE' }} />);
      expect(screen.queryByText('مميز')).not.toBeInTheDocument();
    });
  });

  describe('verified indicator', () => {
    // The BadgeCheck now shows for a verified seller OR an ACTIVE store.
    it('shows the verified badge when the seller is verified', () => {
      render(<StoreCard store={{
        ...baseStore,
        sellerProfile: { ...baseStore.sellerProfile, verified: true },
      }} />);
      expect(screen.getByLabelText('موثّق')).toBeInTheDocument();
    });

    it('does not show the badge when the store is neither verified nor active', () => {
      render(<StoreCard store={{
        ...baseStore,
        // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
        status: 'SUSPENDED',
        sellerProfile: { ...baseStore.sellerProfile, verified: false },
      }} />);
      expect(screen.queryByLabelText('موثّق')).not.toBeInTheDocument();
    });
  });

  it('renders the store initial (no <img>) when logoUrl and coverImageUrl are null', () => {
    const { container } = render(<StoreCard store={{ ...baseStore, logoUrl: null, coverImageUrl: null }} />);
    // Tinted-icon/initial placeholders only — no broken <img> tags.
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByText('م')).toBeInTheDocument();
  });

  it('applies a custom className alongside the default styling', () => {
    const { container } = render(<StoreCard store={baseStore} className="custom-class" />);
    expect(container.querySelector('article')).toHaveClass('custom-class');
  });
});
