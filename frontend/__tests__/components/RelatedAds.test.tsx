/**
 * __tests__/components/RelatedAds.test.tsx
 *
 * Real logic under test: loading skeleton grid, rendering nothing at
 * all when there's no related data (not even the section/heading —
 * distinct from every other list component's "empty state" pattern),
 * and rendering one AdCard per related ad. AdCard is stubbed to
 * isolate RelatedAds' own logic from AdCard's own dependencies
 * (favorites, auth store, cloudinary), same convention as
 * ImageUpload-stubbing in AdForm.test.tsx.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RelatedAds } from '@/components/ads/RelatedAds';
import { useRelatedAds } from '@/hooks/queries/useAds';

vi.mock('@/hooks/queries/useAds', () => ({
  useRelatedAds: vi.fn(),
}));

vi.mock('@/components/ads/AdCard', () => ({
  AdCard: ({ ad }: { ad: { id: string; title: string } }) => <div data-testid="ad-card">{ad.title}</div>,
}));

const mockUseRelatedAds = vi.mocked(useRelatedAds);

describe('RelatedAds', () => {
  it('shows a skeleton grid of 4 placeholders while loading', () => {
    mockUseRelatedAds.mockReturnValue({ data: undefined, isLoading: true } as never);
    const { container } = render(<RelatedAds adId="ad-1" />);

    expect(screen.getByText('إعلانات مشابهة')).toBeInTheDocument();
    // AdCardSkeleton isn't mocked; the loading state renders a mobile flex
    // rail AND a desktop grid (class grid-cols-2, shown via sm:grid), each
    // with 4 placeholders.
    expect(container.querySelector('.grid-cols-2')?.children.length).toBe(4);
  });

  it('renders nothing (not even the heading) when there is no related data', () => {
    mockUseRelatedAds.mockReturnValue({ data: [], isLoading: false } as never);
    const { container } = render(<RelatedAds adId="ad-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when data is undefined', () => {
    mockUseRelatedAds.mockReturnValue({ data: undefined, isLoading: false } as never);
    const { container } = render(<RelatedAds adId="ad-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders an AdCard for each related ad', () => {
    mockUseRelatedAds.mockReturnValue({
      data: [{ id: 'ad-2', title: 'إعلان أول' }, { id: 'ad-3', title: 'إعلان ثاني' }],
      isLoading: false,
    } as never);
    render(<RelatedAds adId="ad-1" />);

    expect(screen.getByText('إعلانات مشابهة')).toBeInTheDocument();
    // RelatedAds renders two layouts: mobile horizontal strip + sm+ grid.
    // Each ad appears once per layout → 2 ads × 2 layouts = 4 cards in the DOM.
    expect(screen.getAllByTestId('ad-card')).toHaveLength(4);
    expect(screen.getAllByText('إعلان أول').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('إعلان ثاني').length).toBeGreaterThanOrEqual(1);
  });
});
