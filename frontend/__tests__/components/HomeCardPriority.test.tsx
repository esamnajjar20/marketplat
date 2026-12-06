/**
 * __tests__/components/HomeCardPriority.test.tsx
 *
 * LCP-IMAGE-01: the first card of each home rail/grid section must be
 * rendered with priority (eager + fetchpriority=high). Lighthouse on /
 * flagged the LCP image: a lazy card image with no fetchpriority that is
 * not discoverable in the initial document (the feed sections render
 * client-side, so eager loading is the only lever). These tests lock the
 * i===0 propagation for the sections that were missing it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { cleanup } from '@testing-library/react';
import { RecentAds } from '@/components/home/RecentAds';
import { RecentProducts } from '@/components/home/RecentProducts';
import { RecommendedAds } from '@/components/home/RecommendedAds';

const adCardCalls: { priority?: boolean }[] = [];
const productCardCalls: { priority?: boolean }[] = [];

vi.mock('@/components/ads/AdCard', () => ({
  AdCard: (props: { priority?: boolean }) => {
    adCardCalls.push({ priority: props.priority });
    return <div data-testid="ad-card" />;
  },
}));
vi.mock('@/components/stores/ProductCard', () => ({
  ProductCard: (props: { priority?: boolean }) => {
    productCardCalls.push({ priority: props.priority });
    return <div data-testid="product-card" />;
  },
}));
vi.mock('@/components/home/HomeScrollRail', () => ({
  HomeScrollRail: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  HomeScrollRailItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/lib/useDataSaver', () => ({ useDataSaver: () => false }));
vi.mock('@/hooks/queries/useForYouItems', () => ({
  useForYouItems: () => [],
  forYouIdsOf: () => new Set(),
}));
vi.mock('@/lib/homeDedupe', () => ({ dedupeKeepingMin: (items: unknown[]) => items }));

const feedAds = [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }];
const feedProducts = [{ id: 'p1', storeId: 's1' }, { id: 'p2', storeId: 's1' }];
vi.mock('@/hooks/queries/useProducts', () => ({
  useProducts: () => ({ data: { items: feedProducts }, isLoading: false }),
}));
vi.mock('@/hooks/queries/useHomeFeed', () => ({
  useHomeFeed: () => ({
    data: { rails: { ads: { items: feedAds }, products: { items: feedProducts } } },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

const recAds = [{ id: 'r1' }, { id: 'r2' }];
vi.mock('@/hooks/queries/useRecommendations', () => ({
  useRecommendations: () => ({ data: recAds, isLoading: false, isError: false, refetch: vi.fn() }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

describe('LCP-IMAGE-01: first card of each home section is priority', () => {
  beforeEach(() => {
    cleanup();
    adCardCalls.length = 0;
    productCardCalls.length = 0;
  });

  it('RecentAds: only the first card is priority', () => {
    render(<RecentAds />);
    expect(adCardCalls.length).toBe(3);
    expect(adCardCalls[0].priority).toBe(true);
    expect(adCardCalls[1].priority).toBe(false);
    expect(adCardCalls[2].priority).toBe(false);
  });

  it('RecommendedAds: only the first card is priority', () => {
    render(<RecommendedAds />);
    expect(adCardCalls.length).toBe(2);
    expect(adCardCalls[0].priority).toBe(true);
    expect(adCardCalls[1].priority).toBe(false);
  });

  it('RecentProducts: only the first card is priority', () => {
    render(<RecentProducts />);
    expect(productCardCalls.length).toBeGreaterThan(0);
    expect(productCardCalls[0].priority).toBe(true);
    expect(productCardCalls.slice(1).every(c => c.priority === false)).toBe(true);
  });
});
