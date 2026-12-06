/**
 * __tests__/components/AdsPageSsr.test.tsx
 *
 * LCP-SSR-02: /ads must render its results from the server-provided
 * initialPage on the FIRST render (the SSR render), not after a client
 * fetch. Live HTML on 7fac41d shipped only loading.tsx skeletons: the
 * four unconditional ssr:false dynamics in AdsPageClient bailed out of
 * server rendering with no local Suspense boundary, so the whole route
 * segment fell back to client-only rendering (BAILOUT_TO_CLIENT_SIDE_
 * RENDERING x4, zero card markup in the document).
 *
 * These tests pin the data path that makes SSR possible: seeded
 * initialPage renders items synchronously, and AdsPageClient composes
 * the shell with local Suspense boundaries around the client-only
 * toolbar pieces.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SearchResults } from '@/components/ads/SearchResults';
import { AdsPageClient } from '@/components/ads/AdsPageClient';
import { adsApi } from '@/api/ads.api';

vi.mock('@/api/ads.api', () => ({
  adsApi: {
    getAll: vi.fn(),
    searchAds: vi.fn(),
  },
}));

vi.mock('@/components/search/EmptySearchSuggestions', () => ({
  EmptySearchSuggestions: () => null,
}));

vi.mock('@/hooks/queries/useCategories', () => ({
  useCategoryBySlug: vi.fn(() => ({ data: undefined, isLoading: false })),
  useCategories: vi.fn(() => ({ data: [], isLoading: false })),
}));

// The four ssr:false toolbar pieces are client-only; render inert
// stand-ins so this test exercises the real composition around them.
vi.mock('@/components/ads/SearchFilters', () => ({ SearchFilters: () => null }));
vi.mock('@/components/ads/SearchFiltersSheet', () => ({ SearchFiltersSheet: () => null }));
vi.mock('@/components/ads/SearchSortBarWrapper', () => ({ SearchSortBarWrapper: () => null }));
vi.mock('@/components/ads/AdCategoryChips', () => ({ AdCategoryChips: () => null }));

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/ads',
}));

const seededAd = {
  id: 'ad-ssr-1',
  title: 'إعلان اختبار SSR',
  price: 120,
  currency: 'ILS',
  condition: 'used',
  city: 'غزة',
  images: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  user: { id: 'user-1', name: 'بائع اختبار' },
  sellerProfile: { verified: false, averageRating: '0', totalRatings: 0 },
  store: null,
};

const seededPage = {
  items: [seededAd],
  meta: { total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false },
};

const emptyPage = {
  items: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 1, hasNextPage: false, hasPrevPage: false },
};

function renderWithClient(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('LCP-SSR-02: /ads server-rendered first paint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    (adsApi.getAll as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: emptyPage } });
    (adsApi.searchAds as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: emptyPage } });
  });

  it('renders seeded initialPage items on the first render (no client fetch needed)', () => {
    renderWithClient(
      <SearchResults initialPage={seededPage as never} initialPageUpdatedAt={Date.now()} searchParams={{}} />,
    );
    // Synchronous assertion: getBy, not findBy — the SSR render must
    // already contain the card.
    expect(screen.getByText('إعلان اختبار SSR')).toBeTruthy();
  });

  it('AdsPageClient composes the shell and results with the seeded page', async () => {
    renderWithClient(
      <AdsPageClient initialPage={seededPage as never} initialPageUpdatedAt={Date.now()} searchParams={{}} />,
    );
    // The shell renders synchronously; SearchResults itself is a
    // next/dynamic chunk, so its content arrives after the import
    // resolves (findBy, not getBy — the SSR-shape data path is pinned
    // by the first test).
    expect(screen.getByText('الإعلانات')).toBeTruthy();
    expect(await screen.findByText('إعلان اختبار SSR')).toBeTruthy();
  });
});
