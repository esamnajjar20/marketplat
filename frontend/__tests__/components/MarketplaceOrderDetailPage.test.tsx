/**
 * MarketplaceOrderDetailPage: short order number, seller/buyer actions and the
 * cancel flow (confirmation dialog instead of window.confirm).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setupUser } from '@/test-support/user-event';
import { MarketplaceOrderDetailPage } from '@/components/orders/MarketplaceOrderDetailPage';
import { useMarketplaceOrder } from '@/hooks/queries/useMarketplaceOrders';
import { marketplaceOrdersApi } from '@/api/marketplaceOrders.api';

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'cmt0lxqkj002gt54lutaphho7' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/hooks/queries/useMarketplaceOrders', () => ({ useMarketplaceOrder: vi.fn() }));
vi.mock('@/api/marketplaceOrders.api', () => ({ marketplaceOrdersApi: { updateStatus: vi.fn() } }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));
let mockUserId = 'seller-1';
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ user: { id: mockUserId } }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const order = (over: Record<string, unknown> = {}) => ({
  id: 'cmt0lxqkj002gt54lutaphho7', status: 'PENDING', sellerId: 'seller-1', buyerId: 'buyer-1',
  createdAt: '2026-12-01T10:00:00.000Z', total: 120, currency: 'ILS',
  items: [{ id: 'i1', productName: 'حذاء', quantity: 2, unitPrice: 60, lineTotal: 120 }],
  recipientName: 'سامي', recipientPhone: '0599000000', shippingCity: 'غزة', shippingAddress: 'شارع 1',
  ...over,
});

function setOrder(o: unknown, extra: Record<string, unknown> = {}) {
  vi.mocked(useMarketplaceOrder).mockReturnValue({ data: o, isLoading: false, isError: false, refetch: vi.fn(), ...extra } as never);
}
function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MarketplaceOrderDetailPage /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUserId = 'seller-1';
  setOrder(order());
  vi.mocked(marketplaceOrdersApi.updateStatus).mockResolvedValue({ data: { success: true, data: order({ status: 'CANCELLED' }) } } as never);
});

describe('MarketplaceOrderDetailPage', () => {
  it('shows the short order number like the orders list, with the full id as a tooltip', () => {
    renderIt();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('#' + 'cmt0lxqkj002gt54lutaphho7'.slice(-8));
    expect(h1).toHaveAttribute('title', 'cmt0lxqkj002gt54lutaphho7');
  });

  it('shows a loading placeholder', () => {
    setOrder(undefined, { isLoading: true });
    const { container } = renderIt();
    expect(container.querySelector('.loading-pulse')).toBeInTheDocument();
  });

  it('shows the error state with a retry button', async () => {
    const refetch = vi.fn();
    setOrder(undefined, { isError: true, refetch });
    const user = setupUser();
    renderIt();
    expect(screen.getByText('تعذر تحميل تفاصيل الطلب')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('lists items and recipient details', () => {
    renderIt();
    expect(screen.getByText('حذاء')).toBeInTheDocument();
    expect(screen.getByText('سامي')).toBeInTheDocument();
  });

  it('offers the seller the next status step', () => {
    renderIt();
    expect(screen.getByRole('heading', { name: 'إجراءات المتجر' })).toBeInTheDocument();
  });

  it('does not offer seller actions to the buyer', () => {
    mockUserId = 'buyer-1';
    renderIt();
    expect(screen.queryByRole('heading', { name: 'إجراءات المتجر' })).not.toBeInTheDocument();
  });

  it('lets the buyer cancel a pending order but not a confirmed one', () => {
    mockUserId = 'buyer-1';
    const { unmount } = renderIt();
    expect(screen.getByRole('heading', { name: 'إلغاء الطلب' })).toBeInTheDocument();
    unmount();
    setOrder(order({ status: 'CONFIRMED' }));
    renderIt();
    expect(screen.queryByRole('heading', { name: 'إلغاء الطلب' })).not.toBeInTheDocument();
  });

  it('lets the seller cancel a confirmed order', () => {
    setOrder(order({ status: 'CONFIRMED' }));
    renderIt();
    expect(screen.getByRole('heading', { name: 'إلغاء الطلب' })).toBeInTheDocument();
  });

  it('hides cancel for delivered orders', () => {
    setOrder(order({ status: 'DELIVERED' }));
    renderIt();
    expect(screen.queryByRole('heading', { name: 'إلغاء الطلب' })).not.toBeInTheDocument();
  });

  it('asks in a dialog before cancelling and does not call the API yet', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'إلغاء الطلب' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('إلغاء هذا الطلب؟');
    expect(marketplaceOrdersApi.updateStatus).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('cancels the order after confirming in the dialog', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'إلغاء الطلب' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'إلغاء الطلب' }));
    await waitFor(() => expect(marketplaceOrdersApi.updateStatus).toHaveBeenCalled());
    expect(vi.mocked(marketplaceOrdersApi.updateStatus).mock.calls[0][0]).toBe('cmt0lxqkj002gt54lutaphho7');
    expect(vi.mocked(marketplaceOrdersApi.updateStatus).mock.calls[0][1]).toBe('CANCELLED');
  });

  it('keeps the order when the dialog is dismissed', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'إلغاء الطلب' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'رجوع' }));
    expect(marketplaceOrdersApi.updateStatus).not.toHaveBeenCalled();
  });
});
