/**
 * ProductsGrid contract tests. The component uses useInfiniteQuery directly;
 * keep its query state deterministic and assert the actual API query function.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { ProductsGrid } from '@/components/stores/ProductsGrid';
import { productsApi } from '@/api/products.api';
import { writeBrowseCity } from '@/lib/browseCity';

const { mockUseInfiniteQuery } = vi.hoisted(() => ({ mockUseInfiniteQuery: vi.fn() }));
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useInfiniteQuery: mockUseInfiniteQuery };
});

vi.mock('@/api/products.api', () => ({ productsApi: { getAll: vi.fn() } }));

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => mockSearchParams,
  usePathname: () => '/products',
}));

vi.mock('@/components/stores/ProductCard', () => ({
  ProductCard: ({ product, storeId }: { product: { id: string; name: string }; storeId: string }) => (
    <div data-testid={`product-${product.id}`} data-store-id={storeId}>{product.name}</div>
  ),
}));
vi.mock('@/components/shared/skeletons/ProductCardSkeleton', () => ({ ProductCardSkeleton: () => <div data-testid="skeleton" /> }));
vi.mock('@/components/shared/ui/Pagination', () => ({ Pagination: ({ totalPages }: { totalPages: number }) => <div data-testid="pagination">pages:{totalPages}</div> }));

const mockRefetch = vi.fn();
const mockFetchNextPage = vi.fn();
const product = { id: 'product-1', name: 'غطاء آيفون', storeId: 'store-1', store: { id: 'store-1', name: 'متجر الاختبار' } };
const page = (items = [product], meta = { totalPages: 1, total: items.length, page: 1, hasNextPage: false }) => ({ items, meta });

function mockQuery(overrides: Record<string, unknown> = {}) {
  mockUseInfiniteQuery.mockReturnValue({
    data: { pages: [page()] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: mockRefetch,
    fetchNextPage: mockFetchNextPage,
    hasNextPage: false,
    isFetchingNextPage: false,
    ...overrides,
  });
}

function latestQueryOptions(): { queryKey: unknown; queryFn: (ctx: { pageParam: number; signal: AbortSignal }) => Promise<unknown> } {
  return mockUseInfiniteQuery.mock.calls.at(-1)?.[0];
}

async function invokeQuery() {
  const options = latestQueryOptions();
  await options.queryFn({ pageParam: 1, signal: new AbortController().signal });
}

function renderGrid() {
  return render(<ProductsGrid searchParams={Object.fromEntries(mockSearchParams.entries())} />);
}

describe('ProductsGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    writeBrowseCity(undefined);
    vi.mocked(productsApi.getAll).mockResolvedValue({ data: { data: page() } } as never);
    mockQuery();
  });

  it('renders skeleton cards while loading', () => {
    mockQuery({ data: undefined, isLoading: true });
    renderGrid();
    expect(screen.getAllByTestId('skeleton')).toHaveLength(12);
  });

  it('shows an error message with retry on failure', async () => {
    mockQuery({ data: undefined, isError: true });
    const user = setupUser();
    renderGrid();
    expect(screen.getByText('حدث خطأ أثناء تحميل المنتجات')).toBeInTheDocument();
    await user.click(screen.getByText('إعادة المحاولة'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the total product count', () => {
    mockQuery({ data: { pages: [page([product], { totalPages: 1, total: 42, page: 1, hasNextPage: false })] } });
    renderGrid();
    expect(screen.getByText(/42 منتج/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /حفظ البحث/ })).not.toBeInTheDocument();
  });

  it('shows the empty state when total is zero', () => {
    mockQuery({ data: { pages: [page([], { totalPages: 1, total: 0, page: 1, hasNextPage: false })] } });
    renderGrid();
    expect(screen.getByText('لا توجد نتائج')).toBeInTheDocument();
    expect(screen.getByText('لا توجد منتجات مطابقة لهذه الفلاتر')).toBeInTheDocument();
  });

  it('appends the search term to the summary when searching', () => {
    mockSearchParams = new URLSearchParams('search=غطاء');
    mockQuery({ data: { pages: [page([product], { totalPages: 1, total: 5, page: 1, hasNextPage: false })] } });
    renderGrid();
    expect(screen.getByText('غطاء')).toBeInTheDocument();
  });

  it('renders each product and passes through storeId', () => {
    renderGrid();
    const card = screen.getByTestId('product-product-1');
    expect(card).toBeInTheDocument();
    expect(card).toHaveAttribute('data-store-id', 'store-1');
  });

  it('shows a search-aware empty description', () => {
    mockSearchParams = new URLSearchParams('search=سماعات');
    mockQuery({ data: { pages: [page([], { totalPages: 1, total: 0, page: 1, hasNextPage: false })] } });
    renderGrid();
    expect(screen.getByText('لم نجد نتائج لـ "سماعات"')).toBeInTheDocument();
  });

  it('passes URL filters and defaults to the products API query function', async () => {
    mockSearchParams = new URLSearchParams('city=غزة&search=خلاط&sortBy=price&sortOrder=asc&hasPromotion=true');
    renderGrid();
    await invokeQuery();
    expect(productsApi.getAll).toHaveBeenCalledWith(expect.objectContaining({
      search: 'خلاط', city: 'غزة', sortBy: 'price', sortOrder: 'asc', hasPromotion: true, page: 1, limit: expect.any(Number),
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('defaults sort and promotion filters when URL values are absent or invalid', async () => {
    mockSearchParams = new URLSearchParams('hasPromotion=false');
    renderGrid();
    await invokeQuery();
    expect(productsApi.getAll).toHaveBeenCalledWith(expect.objectContaining({ sortBy: 'createdAt', sortOrder: 'desc', hasPromotion: undefined }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('does not render the infinite-scroll trigger when there is no next page', () => {
    renderGrid();
    expect(screen.getByText('تم عرض كل النتائج')).toBeInTheDocument();
  });

  it('renders the infinite-scroll trigger when another page exists', () => {
    mockQuery({
      data: { pages: [page([product], { totalPages: 4, total: 40, page: 1, hasNextPage: true })] },
      hasNextPage: true,
    });
    renderGrid();
    expect(screen.getByRole('button', { name: 'تحميل المزيد' })).toBeInTheDocument();
  });

  // The grid filters only by the URL ?city= param, so the browse-city hint
  // must only appear for an active city filter and name that city.
  it('does not show the browse-city hint when no city filter is active', () => {
    writeBrowseCity('خان يونس');
    renderGrid();
    expect(screen.queryAllByText(/النتائج في/)).toHaveLength(0);
  });

  it('shows the active URL city in the hint, not the browse preference', () => {
    writeBrowseCity('خان يونس');
    mockSearchParams = new URLSearchParams('city=رفح');
    renderGrid();
    expect(screen.getAllByText('رفح').length).toBeGreaterThan(0);
    expect(screen.queryByText('خان يونس')).not.toBeInTheDocument();
  });
});
