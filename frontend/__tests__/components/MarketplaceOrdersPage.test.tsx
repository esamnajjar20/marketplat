/**
 * __tests__/components/MarketplaceOrdersPage.test.tsx
 *
 * Pins the semantic status-badge mapping: a cancelled order renders a
 * destructive badge and a delivered one a success badge instead of the
 * previous one-shade-fits-all muted span.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MarketplaceOrdersPage } from '@/components/orders/MarketplaceOrdersPage';
import { useMarketplaceOrders } from '@/hooks/queries/useMarketplaceOrders';

vi.mock('@/hooks/queries/useMarketplaceOrders', () => ({ useMarketplaceOrders: vi.fn() }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const mockUseMarketplaceOrders = vi.mocked(useMarketplaceOrders);

function orderWith(status: string) {
  return {
    id: 'order-' + status,
    status,
    createdAt: '2026-12-01T10:00:00.000Z',
    total: 50,
    currency: 'ILS',
    items: [{ id: 'i1' }],
    buyer: { name: 'مشتري' },
    store: { name: 'متجر' },
  };
}

describe('MarketplaceOrdersPage status badges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a destructive badge for CANCELLED and soft-success for DELIVERED', () => {
    mockUseMarketplaceOrders.mockReturnValue({
      data: { items: [orderWith('CANCELLED'), orderWith('DELIVERED')], meta: { totalPages: 1 } },
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    } as never);
    render(<MarketplaceOrdersPage />);
    expect(screen.getByText('ملغي').className).toContain('bg-destructive');
    expect(screen.getByText('تم التسليم').className).toContain('bg-success-soft');
  });

  it('renders a soft-warning badge for PENDING', () => {
    mockUseMarketplaceOrders.mockReturnValue({
      data: { items: [orderWith('PENDING')], meta: { totalPages: 1 } },
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    } as never);
    render(<MarketplaceOrdersPage />);
    expect(screen.getByText('بانتظار تأكيد المتجر').className).toContain('bg-warning-soft');
  });
});
