/**
 * __tests__/components/AdDetailSection.test.tsx
 *
 * AdDetailSection is the only real caller of AdDetail's
 * isFavorited prop. Its one piece of real logic is wiring
 * useIsFavorited(id) through to that prop — this pins that down so it
 * can't silently regress back to the always-false default.
 *
 * UX-FIX (frontend audit P2-03): useFavorites({ limit: 100 }) replaced
 * with useFavoriteCheck(id) — mock updated to match.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdDetailSection } from '@/components/ads/AdDetailSection';
import { useAd } from '@/hooks/queries/useAds';
import { useIsFavorited } from '@/hooks/queries/useFavorites';
import type { Ad } from '@/types/ad.types';

vi.mock('@/hooks/queries/useAds', () => ({
  useAd: vi.fn(),
}));

vi.mock('@/hooks/queries/useFavorites', () => ({
  useFavoriteCheck: vi.fn(),
  useIsFavorited: vi.fn(),
}));

vi.mock('@/components/ads/RelatedAds', () => ({
  RelatedAds: () => <div>RelatedAds</div>,
}));

// AdBreadcrumb pulls in useCategoryHref (react-query via useCategories)
// and has its own test coverage — not what this file is testing. Mock
// it out so we don't need a QueryClientProvider just to render this tree.
vi.mock('@/components/ads/AdBreadcrumb', () => ({
  AdBreadcrumb: () => <div>AdBreadcrumb</div>,
}));

vi.mock('@/components/ads/AdDetail', () => ({
  AdDetail: ({ isFavorited }: { isFavorited?: boolean }) => (
    <div>AdDetail isFavorited={String(isFavorited)}</div>
  ),
  // AdBreadcrumb imports this from the same module; keep the mock's
  // shape consistent with the real module even though AdBreadcrumb
  // itself is mocked away above (defensive against re-ordering).
  useCategoryHref: vi.fn(() => undefined),
}));

const baseAd = { id: 'ad-1', title: 'إعلان تجريبي', user: { id: 'u-1' } } as Ad; // AdDetailSection reads ad.user.id for isOwnAd

describe('AdDetailSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading spinner while the ad is loading', () => {
    vi.mocked(useAd).mockReturnValue({ data: undefined, isLoading: true } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText(/AdDetail/)).not.toBeInTheDocument();
  });

  // VISUAL-BATCH2-01 changed the contract: only a REAL 404 from the API
  // shows the "not found" page — an unknown/no-status state (timeout,
  // aborted request, or a settled query with no data) must fall through to
  // the recoverable error UI instead of masquerading as a deleted ad.
  it('shows a "not found" state only on a real 404 response', () => {
    vi.mocked(useAd).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: { message: 'Not Found', statusCode: 404 },
      refetch: vi.fn(),
      isFetching: false,
    } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);
    expect(screen.getByText('الإعلان غير موجود')).toBeInTheDocument();
    expect(screen.queryByText(/AdDetail/)).not.toBeInTheDocument();
  });

  it('does not show "not found" when the query settles with no data and no error status', () => {
    vi.mocked(useAd).mockReturnValue({ data: undefined, isLoading: false, isError: false } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);
    expect(screen.queryByText('الإعلان غير موجود')).not.toBeInTheDocument();
    expect(screen.getByText('حدث خطأ أثناء تحميل الإعلان')).toBeInTheDocument();
  });

  // [w1] non-404 fetch failure surfaces an error EmptyState whose retry
  // is the shared Button (role=button), not a bare <button> without a
  // focus ring.
  it('offers a retry control on a non-404 fetch error', () => {
    const refetch = vi.fn();
    vi.mocked(useAd).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('server boom'),
      refetch,
      isFetching: false,
    } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);
    expect(screen.getByText('حدث خطأ أثناء تحميل الإعلان')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'إعادة المحاولة' });
    retry.click();
    expect(refetch).toHaveBeenCalled();
  });

  it('calls useIsFavorited with the ad id', () => {
    vi.mocked(useAd).mockReturnValue({ data: baseAd, isLoading: false } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);

    expect(useIsFavorited).toHaveBeenCalledWith('ad-1');
  });

  it('passes isFavorited=true through to AdDetail when the ad is already favorited', () => {
    vi.mocked(useAd).mockReturnValue({ data: baseAd, isLoading: false } as never);
    vi.mocked(useIsFavorited).mockReturnValue(true);

    render(<AdDetailSection id="ad-1" />);

    expect(screen.getByText('AdDetail isFavorited=true')).toBeInTheDocument();
  });

  it('passes isFavorited=false through to AdDetail when it is not favorited', () => {
    vi.mocked(useAd).mockReturnValue({ data: baseAd, isLoading: false } as never);
    vi.mocked(useIsFavorited).mockReturnValue(false);

    render(<AdDetailSection id="ad-1" />);

    expect(screen.getByText('AdDetail isFavorited=false')).toBeInTheDocument();
  });
});
