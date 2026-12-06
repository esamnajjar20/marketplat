/**
 * Unit tests for POSDialog.
 * Place under: frontend/__tests__/components/POSDialog.test.tsx
 * Run: npx vitest run __tests__/components/POSDialog.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/shared/ui/Dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
}));
vi.mock('@/hooks/queries/useProducts', () => ({ useMyProducts: vi.fn() }));
vi.mock('@/hooks/queries/useCustomers', () => ({ useCustomerSearch: vi.fn() }));
vi.mock('@/hooks/mutations/useSaleMutations', () => ({ useCreateSale: vi.fn() }));
vi.mock('@/components/sales/payments/MixedPaymentForm', () => ({
  MixedPaymentForm: ({ onChange }: any) => (
    <button type="button" data-testid="mixed-form" onClick={() => onChange([{ amount: '5', method: 'CASH' }])}>mixed</button>
  ),
}));
vi.mock('@/components/sales/payments/InstallmentForm', () => ({
  InstallmentForm: ({ onChange }: any) => (
    <button type="button" data-testid="installment-form" onClick={() => onChange([{ amount: 10, dueDate: '2027-01-01' }])}>installments</button>
  ),
}));

import { POSDialog } from '@/components/sales/POSDialog';
import { useMyProducts } from '@/hooks/queries/useProducts';
import { useCustomerSearch } from '@/hooks/queries/useCustomers';
import { useCreateSale } from '@/hooks/mutations/useSaleMutations';

const mockMutateAsync = vi.fn();
const mockRefetch = vi.fn();

const products = [
  { id: 'p1', name: 'شاي', price: 10, effectivePrice: null, stockQuantity: 5, status: 'ACTIVE', storeId: 's1', images: [] },
  { id: 'p2', name: 'قهوة', price: 20, effectivePrice: { price: 15 }, stockQuantity: 0, status: 'ACTIVE', storeId: 's1', images: ['img.jpg'] },
  { id: 'p3', name: 'سكر', price: 7, effectivePrice: null, stockQuantity: null, status: 'ARCHIVED', storeId: 's1', images: [] },
] as any[];

function mockProducts(state: Partial<{ items: any[]; isLoading: boolean; isError: boolean }> = {}) {
  (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
    data: state.items === undefined ? { items: products } : { items: state.items },
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
    refetch: mockRefetch,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockProducts();
  (useCustomerSearch as ReturnType<typeof vi.fn>).mockReturnValue({ data: [] });
  (useCreateSale as ReturnType<typeof vi.fn>).mockReturnValue({ mutateAsync: mockMutateAsync, isPending: false });
  mockMutateAsync.mockResolvedValue({});
});

async function addTea(user: ReturnType<typeof setupUser>) {
  await user.click(screen.getByRole('button', { name: /شاي/ }));
}

describe('product list', () => {
  it('lists only active products and shows stock info', () => {
    render(<POSDialog open onOpenChange={vi.fn()} />);
    expect(screen.getByText('شاي')).toBeInTheDocument();
    expect(screen.queryByText('سكر')).not.toBeInTheDocument();
    expect(screen.getByText('نفد المخزون')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /قهوة/ })).toBeDisabled();
  });

  it('filters by the search query and shows a no-match note', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await user.type(screen.getByPlaceholderText('ابحث عن منتج…'), 'zzz');
    expect(screen.getByText(/لا توجد منتجات تطابق بحثك/)).toBeInTheDocument();
  });

  it('shows loading and error states with a retry', async () => {
    const user = setupUser();
    mockProducts({ isLoading: true });
    const { rerender } = render(<POSDialog open onOpenChange={vi.fn()} />);
    expect(screen.getByText('جارٍ تحميل المنتجات…')).toBeInTheDocument();
    mockProducts({ isError: true });
    rerender(<POSDialog open onOpenChange={vi.fn()} />);
    expect(screen.getByText('تعذر تحميل المنتجات.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(mockRefetch).toHaveBeenCalled();
  });
});

describe('cart', () => {
  it('adds a product, increments on re-add and caps at stock', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    expect(screen.getByText('السلة (1)')).toBeInTheDocument();
    for (let i = 0; i < 10; i += 1) await addTea(user);
    expect(screen.getByLabelText('الكمية')).toHaveValue(5);
    expect(screen.getByText('5 قطعة')).toBeInTheDocument();
  });

  it('removes a line from the cart', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'حذف' }));
    expect(screen.getByText('أضف المنتجات إلى السلة.')).toBeInTheDocument();
  });

  it('clamps the discount to the unit price', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    fireEvent.change(screen.getByLabelText('الخصم'), { target: { value: '999' } });
    expect(screen.getByLabelText('الخصم')).toHaveValue(10);
  });

  it('keeps إتمام البيع disabled while the cart is empty', () => {
    render(<POSDialog open onOpenChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'إتمام البيع' })).toBeDisabled();
  });
});

describe('submit', () => {
  it('creates a fully paid cash sale with line items', async () => {
    const user = setupUser();
    const onOpenChange = vi.fn();
    render(<POSDialog open onOpenChange={onOpenChange} />);
    await addTea(user);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    const payload = mockMutateAsync.mock.calls[0][0];
    expect(payload.storeId).toBe('s1');
    expect(payload.entityTitle).toBe('شاي');
    expect(payload.quantity).toBe(2);
    expect(payload.paidAmount).toBe(20);
    expect(payload.paymentStatus).toBe('PAID');
    expect(payload.dueDate).toBeNull();
    expect(payload.buyerName).toBe('عميل نقدي');
    expect(payload.items).toEqual([{ productId: 'p1', quantity: 2, unitPrice: 10, discount: 0 }]);
    expect(payload.payment).toEqual({ amount: 20, method: 'CASH' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('creates an unpaid sale in آجل mode with a due date', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'آجل' }));
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    const payload = mockMutateAsync.mock.calls[0][0];
    expect(payload.paidAmount).toBe(0);
    expect(payload.paymentStatus).toBe('UNPAID');
    expect(payload.dueDate).toBeTruthy();
    expect(payload.payment).toBeUndefined();
  });

  it('blocks partial mode until a valid mixed payment is entered', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'متعدد' }));
    expect(screen.getByRole('button', { name: 'إتمام البيع' })).toBeDisabled();
    await user.click(screen.getByTestId('mixed-form'));
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    const payload = mockMutateAsync.mock.calls[0][0];
    expect(payload.paymentStatus).toBe('PARTIAL');
    expect(payload.payments).toEqual([{ amount: 5, method: 'CASH', transferRef: undefined }]);
  });

  it('blocks installments until the installment total matches the sale total', async () => {
    const user = setupUser();
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'تقسيط' }));
    expect(screen.getByRole('button', { name: 'إتمام البيع' })).toBeDisabled();
    await user.click(screen.getByTestId('installment-form'));
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync.mock.calls[0][0].installments).toEqual([{ amount: 10, dueDate: '2027-01-01' }]);
  });

  it('closes quietly when the sale is queued offline', async () => {
    const user = setupUser();
    const onOpenChange = vi.fn();
    mockMutateAsync.mockRejectedValue({ code: 'OFFLINE_SALE_QUEUED' });
    render(<POSDialog open onOpenChange={onOpenChange} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('uses the multi-product title when the cart has several products', async () => {
    const user = setupUser();
    mockProducts({ items: [products[0], { ...products[1], id: 'p4', name: 'حليب', stockQuantity: 3 }] });
    render(<POSDialog open onOpenChange={vi.fn()} />);
    await addTea(user);
    await user.click(screen.getByRole('button', { name: /حليب/ }));
    await user.click(screen.getByRole('button', { name: 'إتمام البيع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync.mock.calls[0][0].entityTitle).toBe('شاي + 1 منتجات');
  });
});
