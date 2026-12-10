import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderWithProviders as render, screen, waitFor } from '@/test-support/render';
import { setupUser } from '@/test-support/user-event';
import { PromotedLoadMore } from '@/components/promoted/PromotedLoadMore';
import { productsApi } from '@/api/products.api';

vi.mock('@/api/products.api', () => ({
  productsApi: { getAll: vi.fn() },
}));

// ProductCard pulls in stores/cart contexts; the list identity matters here,
// not the card internals.
vi.mock('@/components/stores/ProductCard', () => ({
  ProductCard: ({ product }: { product: { id: string; name?: string } }) => (
    <div data-testid={`product-${product.id}`}>{product.name}</div>
  ),
}));

function page(items: Array<{ id: string }>, meta: Record<string, unknown>) {
  // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
  return { data: { data: { items, meta } } } as Awaited<ReturnType<typeof productsApi.getAll>>;
}

describe('PromotedLoadMore', () => {
  beforeEach(() => {
    vi.mocked(productsApi.getAll).mockReset();
  });

  it('loads the next promoted page only after an explicit click', async () => {
    // Page 1 fetched on mount (hasNextPage), page 2 only after the click.
    vi.mocked(productsApi.getAll)
      .mockResolvedValueOnce(page([{ id: 'p-1' }], { page: 1, hasNextPage: true, total: 3 }))
      .mockResolvedValueOnce(page([{ id: 'p-2' }], { page: 2, hasNextPage: false, total: 3 }));

    const user = setupUser();
    render(<PromotedLoadMore hasServerSeed />);

    // Page 1 is server-seeded, so it is sliced off the visible list.
    await waitFor(() => expect(productsApi.getAll).toHaveBeenCalledTimes(1));
    expect(productsApi.getAll).toHaveBeenLastCalledWith(
      expect.objectContaining({ hasPromotion: true, page: 1, limit: 16 }),
      expect.anything(),
    );
    expect(productsApi.getAll).toHaveBeenCalledTimes(1);

    await user.click(await screen.findByRole('button', { name: 'تحميل المزيد' }));

    await waitFor(() => expect(productsApi.getAll).toHaveBeenCalledTimes(2));
    expect(productsApi.getAll).toHaveBeenLastCalledWith(
      {
        hasPromotion: true,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 2,
        limit: 16,
      },
      expect.anything(),
    );
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'تحميل المزيد' })).not.toBeInTheDocument();
    });
  });

  it('does not repeat server-rendered products or duplicate IDs on a later page', async () => {
    vi.mocked(productsApi.getAll)
      .mockResolvedValueOnce(page([{ id: 'p-1' }], { page: 1, hasNextPage: true, total: 2 }))
      .mockResolvedValueOnce(page([{ id: 'p-1' }, { id: 'p-2' }, { id: 'p-2' }], { page: 2, hasNextPage: false, total: 2 }));
    const user = setupUser();
    render(<PromotedLoadMore hasServerSeed serverIds={['p-1']} />);
    await user.click(await screen.findByRole('button', { name: 'تحميل المزيد' }));
    expect(await screen.findByTestId('product-p-2')).toBeInTheDocument();
    expect(screen.queryByTestId('product-p-1')).not.toBeInTheDocument();
  });

  it('shows an error and offers retry when the initial load fails', async () => {
    vi.mocked(productsApi.getAll).mockRejectedValue(new Error('network error'));

    render(<PromotedLoadMore hasServerSeed={false} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر تحميل العروض المروّجة.');
    const retry = await screen.findByRole('button', { name: 'إعادة المحاولة' });
    expect(retry).toBeInTheDocument();

    // Retry recovers: next call succeeds and the list renders.
    vi.mocked(productsApi.getAll).mockResolvedValue(
      page([{ id: 'p-9', name: 'عرض مميز' } as { id: string }], { page: 1, hasNextPage: false, total: 1 }),
    );
    const user = setupUser();
    await user.click(retry);
    expect(await screen.findByTestId('product-p-9')).toHaveTextContent('عرض مميز');
  });
});
