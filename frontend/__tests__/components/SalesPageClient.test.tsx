/**
 * Unit tests for SalesPageClient.
 * Place under: frontend/__tests__/components/SalesPageClient.test.tsx
 * Run: npx vitest run __tests__/components/SalesPageClient.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/queries/useSales', () => ({ useSales: vi.fn(), useSalesDashboard: vi.fn() }));
vi.mock('@/components/sales/SalesSummary', () => ({
  SalesSummary: () => <div data-testid="summary" />,
}));
vi.mock('@/components/sales/SaleCard', () => ({
  SaleCard: ({ sale }: any) => <article data-testid={`sale-${sale.id}`} />,
}));
vi.mock('@/components/sales/AddSaleDialog', () => ({
  AddSaleDialog: ({ open }: any) => (open ? <div data-testid="add-sale" /> : null),
}));
vi.mock('@/components/sales/POSDialog', () => ({
  POSDialog: ({ open }: any) => (open ? <div data-testid="pos" /> : null),
}));

import { SalesPageClient } from '@/components/sales/SalesPageClient';
import { useSales, useSalesDashboard } from '@/hooks/queries/useSales';

const sales = useSales as ReturnType<typeof vi.fn>;
const dashboard = useSalesDashboard as ReturnType<typeof vi.fn>;
const mockRefetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  sales.mockReturnValue({
    data: { items: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }, { id: 's5' }] },
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
  });
  dashboard.mockReturnValue({ data: { summary: {} } });
});

describe('SalesPageClient', () => {
  it('shows at most the first four recent sales and the summary', () => {
    render(<SalesPageClient />);
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    expect(screen.getByTestId('sale-s4')).toBeInTheDocument();
    expect(screen.queryByTestId('sale-s5')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'عرض الكل' })).toBeInTheDocument();
  });

  it('hides the summary until the dashboard loads', () => {
    dashboard.mockReturnValue({ data: undefined });
    render(<SalesPageClient />);
    expect(screen.queryByTestId('summary')).not.toBeInTheDocument();
  });

  it('shows loading placeholders and an error state with retry', async () => {
    const user = setupUser();
    sales.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: mockRefetch });
    const { container, rerender } = render(<SalesPageClient />);
    expect(container.querySelectorAll('.loading-pulse').length).toBeGreaterThan(0);
    sales.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: mockRefetch });
    rerender(<SalesPageClient />);
    expect(screen.getByText('تعذر تحميل أحدث المبيعات.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the empty state with both sale-entry actions', () => {
    sales.mockReturnValue({ data: { items: [] }, isLoading: false, isError: false, refetch: mockRefetch });
    render(<SalesPageClient />);
    expect(screen.getByText('لا توجد مبيعات بعد')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تسجيل أول بيع' })).toBeInTheDocument();
  });

  it('opens the add-sale and POS dialogs from the header buttons', async () => {
    const user = setupUser();
    render(<SalesPageClient />);
    await user.click(screen.getByRole('button', { name: /تسجيل بيع/ }));
    expect(screen.getByTestId('add-sale')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /نقطة بيع متعددة المنتجات/ }));
    expect(screen.getByTestId('pos')).toBeInTheDocument();
  });
});
