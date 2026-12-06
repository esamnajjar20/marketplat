/**
 * Unit tests for ReturnSaleDialog.
 * Place under: frontend/__tests__/components/ReturnSaleDialog.test.tsx
 * Run: npx vitest run __tests__/components/ReturnSaleDialog.test.tsx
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
vi.mock('@/hooks/mutations/useSaleMutations', () => ({ useReturnSale: vi.fn() }));

import { ReturnSaleDialog } from '@/components/sales/ReturnSaleDialog';
import { useReturnSale } from '@/hooks/mutations/useSaleMutations';

const mockMutateAsync = vi.fn();

const sale = {
  id: 'sale-1',
  entityTitle: 'شاي أخضر',
  invoiceNumber: 'INV-9',
  totalPrice: 40,
  unitPrice: 20,
  quantity: 2,
  refundedAmount: 0,
  returns: [],
  items: [
    { id: 'i1', title: 'شاي', quantity: 2, returnedQuantity: 0, unitPrice: 20, lineTotal: 40 },
    { id: 'i2', title: 'قهوة', quantity: 1, returnedQuantity: 1, unitPrice: 15, lineTotal: 15 },
  ],
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  (useReturnSale as ReturnType<typeof vi.fn>).mockReturnValue({ mutateAsync: mockMutateAsync, isPending: false });
  mockMutateAsync.mockResolvedValue({});
});

describe('ReturnSaleDialog', () => {
  it('renders nothing when closed and the invoice when open', () => {
    const { rerender } = render(<ReturnSaleDialog sale={sale} open={false} onOpenChange={vi.fn()} />);
    expect(screen.queryByText('تسجيل مرتجع')).not.toBeInTheDocument();
    rerender(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    expect(screen.getByText('INV-9')).toBeInTheDocument();
  });

  it('prefills the refund from the first item unit value', () => {
    render(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    expect(screen.getByLabelText(/مبلغ الاسترداد/)).toHaveValue(20);
  });

  it('caps the quantity at the remaining returnable amount of the selected item', () => {
    render(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('الصنف'), { target: { value: 'i2' } });
    // i2 is fully returned: max is 0, so submit stays disabled
    expect(screen.getByRole('button', { name: 'تسجيل المرتجع' })).toBeDisabled();
  });

  it('blocks a refund above the suggested cap', () => {
    render(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/مبلغ الاسترداد/), { target: { value: '999' } });
    expect(screen.getByRole('button', { name: 'تسجيل المرتجع' })).toBeDisabled();
  });

  it('submits the return payload with an offline operation id and closes', async () => {
    const user = setupUser();
    const onOpenChange = vi.fn();
    render(<ReturnSaleDialog sale={sale} open onOpenChange={onOpenChange} />);
    fireEvent.change(screen.getByLabelText('السبب'), { target: { value: 'WRONG_ITEM' } });
    fireEvent.change(screen.getByLabelText('ملاحظة'), { target: { value: '  كرتون مكسور  ' } });
    await user.click(screen.getByRole('button', { name: 'تسجيل المرتجع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    const call = mockMutateAsync.mock.calls[0][0];
    expect(call.id).toBe('sale-1');
    expect(call.payload.itemId).toBe('i1');
    expect(call.payload.quantity).toBe(1);
    expect(call.payload.refundAmount).toBe(20);
    expect(call.payload.reason).toBe('WRONG_ITEM');
    expect(call.payload.reasonNote).toBe('كرتون مكسور');
    expect(call.payload.restockedToInventory).toBe(true);
    expect(call.payload.offlineOperationId).toBeTruthy();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('reuses the same offline operation id when retrying the identical payload', async () => {
    const user = setupUser();
    mockMutateAsync.mockRejectedValueOnce(new Error('شبكة مقطوعة'));
    render(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'تسجيل المرتجع' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('شبكة مقطوعة'));
    await user.click(screen.getByRole('button', { name: 'تسجيل المرتجع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(2));
    const first = mockMutateAsync.mock.calls[0][0].payload.offlineOperationId;
    const second = mockMutateAsync.mock.calls[1][0].payload.offlineOperationId;
    expect(second).toBe(first);
  });

  it('omits itemId for legacy single-item sales', async () => {
    const user = setupUser();
    const legacy = { ...sale, items: [] } as any;
    render(<ReturnSaleDialog sale={legacy} open onOpenChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'تسجيل المرتجع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync.mock.calls[0][0].payload.itemId).toBeUndefined();
  });

  it('toggles restocking off', async () => {
    const user = setupUser();
    render(<ReturnSaleDialog sale={sale} open onOpenChange={vi.fn()} />);
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'تسجيل المرتجع' }));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync.mock.calls[0][0].payload.restockedToInventory).toBe(false);
  });
});
