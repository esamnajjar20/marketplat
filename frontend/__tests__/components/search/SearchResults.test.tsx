/**
 * __tests__/components/search/SearchResults.test.tsx
 *
 * Covers components/search/SearchResults.tsx:
 *   - reads q/city/type/categoryId/sort/page/lat/lng/radius from the URL
 *     and forwards them to useSearch.
 *   - loading / error (with retry) / empty / populated states.
 *   - pagination only renders when totalPages > 1.
 *   - analytics `track('SEARCH', ...)` fires only when q is present, and
 *     only once per distinct q/city/type/categoryId/page combination.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { setupUser } from '@/test-support/user-event';
import { SearchResults } from '@/components/search/SearchResults';
import { track } from '@/lib/analytics';

let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/search',
}));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
vi.mock('@/components/ads/SaveSearchButton', () => ({
  SaveSearchButton: () => null,
}));

// EmptySearchSuggestions pulls useCategories (React Query). Stub it so
// empty-state tests don't require a live QueryClient for that subtree.
vi.mock('@/components/search/EmptySearchSuggestions', () => ({
  EmptySearchSuggestions: () => null,
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useInfiniteQuery: vi.fn() };
});

vi.mock('@/components/shared/list/InfiniteScrollTrigger', () => ({
  InfiniteScrollTrigger: ({ hasNextPage }: { hasNextPage: boolean }) => (
    <div data-testid="infinite-scroll-trigger" data-has-next-page={String(hasNextPage)} />
  ),
}));

vi.mock('@/lib/analytics', () => ({
  track: vi.fn(),
}));

vi.mock('@/components/search/UnifiedResultCard', () => ({
  UnifiedResultCard: ({ result }: { result: { id: string; title: string } }) => (
    <div data-testid="result-card">{result.title}</div>
  ),
}));

const baseResult = {
  id: 'r1',
  type: 'ad' as const,
  title: 'لابتوب ديل',
  description: '',
  image: null,
  city: 'غزة',
  rating: 0,
  views: 5,
  price: '100',
  seller: { id: 's1', name: 'بائع', verified: false, type: 'seller_profile' as const },
  createdAt: new Date().toISOString(),
  distanceKm: null,
};

function mockSearchState(overrides: Record<string, any> = {}) {
  const { data, ...rest } = overrides;
  vi.mocked(useInfiniteQuery).mockReturnValue({
    data: data ? { pages: [data], pageParams: [1] } : undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    ...rest,
  } as never);
}

function renderResults(ui: React.ReactElement = <SearchResults />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(ui, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
}

describe('SearchResults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
  });

  it('reads all query/filter/geo params from the URL and forwards them to useSearch', () => {
    mockSearchParams = new URLSearchParams({
      q: 'هاتف', city: 'غزة', type: 'products', categoryId: 'cat-1',
      sort: 'newest', page: '2', lat: '31.9', lng: '35.2', radius: '15',
    });
    mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 } } });
    renderResults();

    const queryKey = vi.mocked(useInfiniteQuery).mock.calls.at(-1)?.[0].queryKey as unknown[];
    expect(queryKey[0]).toBe('search');
    expect(queryKey[1]).toBe('infinite');
    expect(queryKey[2]).toEqual(expect.objectContaining({
      q: 'هاتف', city: 'غزة', type: 'products', categoryId: 'cat-1',
      sort: 'newest', pageSize: expect.any(Number), lat: 31.9, lng: 35.2, radius: 15,
    }));
  });

  it('defaults type to "all", sort to "relevance", and page to 1 when absent', () => {
    mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 } } });
    renderResults();

    const queryKey = vi.mocked(useInfiniteQuery).mock.calls.at(-1)?.[0].queryKey as unknown[];
    expect(queryKey[2]).toEqual(expect.objectContaining({ type: 'all', sort: 'relevance', lat: undefined, lng: undefined }));
  });

  it('does not label the previous browse results as matches while a new search loads', () => {
    mockSearchParams = new URLSearchParams({ q: 'هاتف' });
    mockSearchState({ isLoading: true, isFetching: true });
    renderResults();

    expect(screen.queryByTestId('result-card')).not.toBeInTheDocument();
    expect(screen.queryByText(/بحثاً عن/)).not.toBeInTheDocument();
    const options = vi.mocked(useInfiniteQuery).mock.calls.at(-1)?.[0];
    expect(options?.placeholderData).toBeUndefined();
  });

  it('retries the same query after manual resubmission without restarting an in-flight request', () => {
    const refetch = vi.fn();
    mockSearchState({ isError: true, refetch });
    const { rerender } = renderResults();
    expect(refetch).not.toHaveBeenCalled();
    rerender(<SearchResults resubmitCount={1} />);
    expect(refetch).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: false });
  });

  it('shows a loading spinner while isLoading is true', () => {
    mockSearchState({ isLoading: true });
    renderResults();
    // Loading state is the shared Skeleton grid (class .skeleton-shimmer).
    expect(document.querySelector('.skeleton-shimmer, .loading-pulse, .animate-pulse')).toBeTruthy();
  });

  it('shows an error message with a retry action on isError', async () => {
    const refetch = vi.fn();
    mockSearchState({ isError: true, refetch });
    const user = setupUser();
    renderResults();

    expect(screen.getByText('حدث خطأ أثناء تحميل النتائج')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('shows the empty state when there are no items', () => {
    mockSearchParams = new URLSearchParams({ q: 'شيء غريب' });
    mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 } } });
    renderResults();

    expect(screen.getByText('لا توجد نتائج')).toBeInTheDocument();
    expect(screen.getByText(/لم نجد نتائج لـ/)).toBeInTheDocument();
  });

  it('distinguishes an empty device index from a confirmed online zero', () => {
    mockSearchParams = new URLSearchParams({ q: 'هاتف' });
    mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 }, fromOfflineIndex: true } });
    renderResults();
    expect(screen.getByText('لا توجد نتائج محلية')).toBeInTheDocument();
    expect(screen.getByText('لا توجد نتائج في البيانات المحفوظة')).toBeInTheDocument();
    expect(screen.queryByText('لا توجد نتائج', { exact: true })).not.toBeInTheDocument();
  });

  it('shows a generic empty description when there is no query (filter-only search)', () => {
    mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 } } });
    renderResults();
    expect(screen.getByText(/لا توجد نتائج مطابقة لهذه الفلاتر/)).toBeInTheDocument();
  });

  it('renders a card per result and the result count', () => {
    mockSearchState({
      data: { items: [baseResult, { ...baseResult, id: 'r2', title: 'هاتف' }], meta: { total: 2, totalPages: 1 } },
    });
    renderResults();

    expect(screen.getByText('نتيجتان')).toBeInTheDocument();
    expect(screen.getAllByTestId('result-card')).toHaveLength(2);
  });

  it('renders the search-term suffix in the count line when q is present', () => {
    mockSearchParams = new URLSearchParams({ q: 'لابتوب' });
    mockSearchState({ data: { items: [baseResult], meta: { total: 1, totalPages: 1 } } });
    renderResults();
    const suffix = screen.getByText(/بحثاً عن/);
    expect(suffix).toBeInTheDocument();
    expect(suffix).toHaveTextContent('لابتوب');
  });

  it('does not render pagination when totalPages is 1', () => {
    mockSearchState({ data: { items: [baseResult], meta: { total: 1, totalPages: 1 } } });
    renderResults();
    expect(screen.getByTestId('infinite-scroll-trigger')).toHaveAttribute('data-has-next-page', 'false');
  });

  it('renders pagination when totalPages > 1', () => {
    mockSearchState({ data: { items: [baseResult], meta: { total: 30, totalPages: 3 } }, hasNextPage: true });
    renderResults();
    expect(screen.getByTestId('infinite-scroll-trigger')).toHaveAttribute('data-has-next-page', 'true');
  });

  describe('analytics', () => {
    it('does not track when there is no q', () => {
      mockSearchState({ data: { items: [], meta: { total: 0, totalPages: 1 } } });
      renderResults();
      expect(track).not.toHaveBeenCalled();
    });

    it('tracks a SEARCH event with the resolved result count when q is present', () => {
      mockSearchParams = new URLSearchParams({ q: 'لابتوب', city: 'غزة', type: 'products', categoryId: 'cat-1' });
      mockSearchState({ data: { items: [baseResult], meta: { total: 7, totalPages: 1 } } });
      renderResults();

      expect(track).toHaveBeenCalledWith('SEARCH', {
        q: 'لابتوب', city: 'غزة', type: 'products', categoryId: 'cat-1', resultCount: 7,
      });
    });
  });
});
