/**
 * Unit tests for SaleCard.
 * Place under: frontend/__tests__/components/SaleCard.test.tsx
 * Run: npx vitest run __tests__/components/SaleCard.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/queries/useSales', () => ({ useSalesCostSettings: vi.fn() }));
vi.mock('@/components/sales/payments/AddPaymentDialog', () => ({
  AddPaymentDialog: ({ open }: any) => (open ? <div data-testid="pay-dialog" /> : null),
}));
vi.mock('@/components/sales/ReturnSaleDialog', () => ({
  ReturnSaleDialog: ({ open }: any) => (open ? <div data-testid="return-dialog" /> : null),
}));
vi.mock('@/components/sales/payments/PaymentStatusBadge', () => ({
  PaymentStatusBadge: ({ status }: any) => <span data-testid="status-badge">{status}</span>,
}));

import { SaleCard } from '@/components/sales/SaleCard';
import { useSalesCostSettings } from '@/hooks/queries/useSales';

const sale = {
  id: 'sale-1',
  entityType: 'PRODUCT',
  entityTitle: 'شاي أخضر',
  buyerName: 'محمد',
  buyerPhone: '0598111222',
  paymentStatus: 'PARTIAL',
  totalPrice: 100,
  paidAmount: 40,
  dueAmount: 60,
  refundedAmount: 0,
  costPrice: 5,
  quantity: 2,
  invoiceNumber: 'INV-1',
  soldAt: '2026-12-01T10:00:00Z',
  items: [{ id: 'i1' }, { id: 'i2' }],
  returns: [],
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  (useSalesCostSettings as ReturnType<typeof vi.fn>).mockReturnValue({ data: { enabled: true } });
});

describe('SaleCard', () => {
  it('shows the type, buyer, amounts, invoice and multi-item count', () => {
    render(<SaleCard sale={sale} />);
    expect(screen.getByText('منتج')).toBeInTheDocument();
    expect(screen.getByText('شاي أخضر')).toBeInTheDocument();
    expect(screen.getByText(/محمد · 0598111222 · 2 أصناف/)).toBeInTheDocument();
    expect(screen.getByText('INV-1')).toBeInTheDocument();
    expect(screen.getByTestId('status-badge')).toHaveTextContent('PARTIAL');
  });

  it('computes profit as net minus cost times quantity', () => {
    render(<SaleCard sale={sale} />);
    expect(screen.getByText('الربح')).toBeInTheDocument();
    expect(screen.getByText(/90/)).toBeInTheDocument();
  });

  it('hides profit when cost settings are disabled or cost is missing', () => {
    (useSalesCostSettings as ReturnType<typeof vi.fn>).mockReturnValue({ data: { enabled: false } });
    const { rerender } = render(<SaleCard sale={sale} />);
    expect(screen.queryByText('الربح')).not.toBeInTheDocument();
    (useSalesCostSettings as ReturnType<typeof vi.fn>).mockReturnValue({ data: { enabled: true } });
    rerender(<SaleCard sale={{ ...sale, costPrice: null }} />);
    expect(screen.queryByText('الربح')).not.toBeInTheDocument();
  });

  it('nets refunded amounts into the total and shows the مرتجع badge', () => {
    render(<SaleCard sale={{ ...sale, refundedAmount: 30 }} />);
    expect(screen.getByText('مرتجع')).toBeInTheDocument();
    expect(screen.getByText(/70/)).toBeInTheDocument();
  });

  it('shows the payment button only when money is still due', () => {
    const { rerender } = render(<SaleCard sale={sale} />);
    expect(screen.getByRole('button', { name: 'تسجيل دفعة' })).toBeInTheDocument();
    rerender(<SaleCard sale={{ ...sale, dueAmount: 0, paidAmount: 100, paymentStatus: 'PAID' }} />);
    expect(screen.queryByRole('button', { name: 'تسجيل دفعة' })).not.toBeInTheDocument();
  });

  it('opens the payment dialog from تسجيل دفعة', async () => {
    const user = setupUser();
    render(<SaleCard sale={sale} />);
    await user.click(screen.getByRole('button', { name: 'تسجيل دفعة' }));
    expect(screen.getByTestId('pay-dialog')).toBeInTheDocument();
  });

  it('hides the return button for FREE sales and fully returned quantities', () => {
    const { rerender } = render(<SaleCard sale={{ ...sale, entityType: 'FREE' }} />);
    expect(screen.queryByRole('button', { name: 'إرجاع' })).not.toBeInTheDocument();
    rerender(<SaleCard sale={{ ...sale, returns: [{ quantity: 2 }] }} />);
    expect(screen.queryByRole('button', { name: 'إرجاع' })).not.toBeInTheDocument();
  });

  it('opens the return dialog from إرجاع and links to the receipt', async () => {
    const user = setupUser();
    render(<SaleCard sale={sale} />);
    expect(screen.getByRole('link', { name: /الإيصال/ })).toHaveAttribute('href', '/account/sales/sale-1/receipt');
    await user.click(screen.getByRole('button', { name: 'إرجاع' }));
    expect(screen.getByTestId('return-dialog')).toBeInTheDocument();
  });

  it('falls back to عميل نقدي and a dash invoice when missing', () => {
    render(<SaleCard sale={{ ...sale, buyerName: '', buyerPhone: null, invoiceNumber: null, items: [] }} />);
    expect(screen.getByText('عميل نقدي')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
