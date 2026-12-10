import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ReceiptPage from '@/components/sales/ReceiptPageClient';
import { useSalesReceipt } from '@/hooks/queries/useSales';
import { useDeleteSale } from '@/hooks/mutations/useSaleMutations';

vi.mock('@/hooks/queries/useSales', () => ({ useSalesReceipt: vi.fn() }));
const push = vi.fn();
const mutate = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/hooks/mutations/useSaleMutations', () => ({ useDeleteSale: vi.fn() }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue('') } }));
vi.mock('@/components/sales/payments/PaymentHistoryList', () => ({ PaymentHistoryList: () => null }));
vi.mock('@/components/shared/CloudinaryImage', () => ({ CloudinaryImage: () => null }));

const baseSale = {
  id: 's1', invoiceNumber: 'INV-1', entityTitle: 'x', quantity: 1, totalPrice: '10', paidAmount: '10', dueAmount: '0',
  currency: 'ILS', buyerName: 'علي', buyerPhone: null, soldAt: '2026-12-09T10:00:00.000Z', items: [], payments: [],
};

describe('ReceiptPageClient store header', () => {
  afterEach(() => cleanup());

  beforeEach(() => { vi.mocked(useDeleteSale).mockReturnValue({ mutate, isPending: false } as never); mutate.mockReset(); push.mockReset(); });

  it('shows a polite loading state (role=status) while the receipt loads', () => {
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: true, isError: false, data: undefined } as never);
    render(<ReceiptPage id="s1" />);
    expect(screen.getByRole('status')).toHaveTextContent('جارٍ تحميل الإيصال');
  });

  it('shows a retryable error state instead of bare red text', () => {
    const refetch = vi.fn();
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: true, error: new Error('x'), data: undefined, refetch } as never);
    render(<ReceiptPage id="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /إعادة|حاول/ }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('shows store name and phone when the sale has a store', () => {
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: false, data: { invoiceNumber: 'INV-1', sale: { ...baseSale, store: { id: 'st', name: 'متجر الأمل', phone: '0599000000', logoUrl: null } } } } as never);
    render(<ReceiptPage id="s1" />);
    expect(screen.getByTestId('receipt-store-name')).toHaveTextContent('متجر الأمل');
    expect(screen.getByTestId('receipt-store-phone')).toHaveTextContent('0599000000');
  });

  it('omits the store header for custom sales without a store', () => {
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: false, data: { invoiceNumber: 'INV-1', sale: { ...baseSale, store: null } } } as never);
    render(<ReceiptPage id="s1" />);
    expect(screen.queryByTestId('receipt-store-name')).not.toBeInTheDocument();
  });

  it('asks for confirmation before deleting, then deletes and returns to the sales list', () => {
    vi.mocked(useDeleteSale).mockReturnValue({ mutate, isPending: false } as never);
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: false, data: { invoiceNumber: 'INV-1', sale: { ...baseSale, store: null } } } as never);
    render(<ReceiptPage id="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'حذف البيع' }));
    expect(mutate).not.toHaveBeenCalled();
    const confirmButtons = screen.getAllByRole('button', { name: 'حذف البيع' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    expect(mutate).toHaveBeenCalledWith('s1', expect.any(Object));
    const opts = mutate.mock.calls[0][1] as { onSuccess: () => void };
    opts.onSuccess();
    expect(push).toHaveBeenCalledWith('/account/sales');
  });

  it('shows the refunded amount when the sale has a return', () => {
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: false, data: { invoiceNumber: 'INV-1', sale: { ...baseSale, refundedAmount: '5', store: null } } } as never);
    render(<ReceiptPage id="s1" />);
    expect(screen.getByTestId('receipt-refunded')).toHaveTextContent('المسترجع');
  });

  it('hides the refunded row when nothing was refunded', () => {
    vi.mocked(useSalesReceipt).mockReturnValue({ isLoading: false, isError: false, data: { invoiceNumber: 'INV-1', sale: { ...baseSale, refundedAmount: '0', store: null } } } as never);
    render(<ReceiptPage id="s1" />);
    expect(screen.queryByTestId('receipt-refunded')).not.toBeInTheDocument();
  });
});
