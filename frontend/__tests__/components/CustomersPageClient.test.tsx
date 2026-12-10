/**
 * __tests__/components/CustomersPageClient.test.tsx
 *
 * Covers CRM-FIX-01: the "حفظ العميل" button in the new-customer
 * dialog stayed enabled with an invalid phone even though save()
 * early-returns on isValidBuyerPhone — clicking it did nothing.
 * Now the button is disabled until the phone is valid (or blank).
 * Also covers the error-state retry button (previously the error
 * message had no recovery action inline).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import CustomersPageClient from '@/components/sales/CustomersPageClient';
import { useCustomers, useCustomerOverview } from '@/hooks/queries/useCustomers';
import { useCreateCustomer, useUpdateCustomer } from '@/hooks/mutations/useCustomerMutations';
import { useCustomerSaleDialog } from '@/components/sales/useCustomerSaleDialog';

vi.mock('@/hooks/queries/useCustomers', () => ({
  useCustomers: vi.fn(),
  useCustomerOverview: vi.fn(),
}));

vi.mock('@/hooks/mutations/useCustomerMutations', () => ({
  useCreateCustomer: vi.fn(),
  useUpdateCustomer: vi.fn(),
}));

vi.mock('@/components/sales/useCustomerSaleDialog', () => ({
  useCustomerSaleDialog: vi.fn(),
}));

const EMPTY_OVERVIEW = {
  data: {
    customers: { items: [] },
    summary: {
      totalCustomers: 0,
      vipCustomers: 0,
      debtors: 0,
      inactiveCustomers: 0,
      totalSpent: 0,
      averageCustomerSpend: 0,
    },
    failures: {},
  },
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
};

describe('CustomersPageClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCustomerOverview).mockReturnValue(EMPTY_OVERVIEW as never);
    vi.mocked(useCustomers).mockReturnValue({
      data: { items: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    vi.mocked(useCreateCustomer).mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    } as never);
    vi.mocked(useUpdateCustomer).mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    } as never);
    vi.mocked(useCustomerSaleDialog).mockReturnValue({
      sellTo: vi.fn(),
      repeatLast: vi.fn(),
      busyId: null,
      dialog: null,
    } as never);
  });

  it('disables saving a new customer while the phone is invalid (CRM-FIX-01)', async () => {
    const user = setupUser();
    render(<CustomersPageClient />);
    await user.click(screen.getByRole('button', { name: /عميل جديد/ }));

    const save = screen.getByRole('button', { name: 'حفظ العميل' });
    // Blank phone is allowed (phone is optional) but the name is
    // required, so the button starts disabled.
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText('اسم العميل'), 'محمد');
    // Valid state: name filled, phone blank.
    expect(save).toBeEnabled();

    await user.type(screen.getByLabelText('جوال العميل'), 'abc');
    expect(save).toBeDisabled();

    await user.clear(screen.getByLabelText('جوال العميل'));
    await user.type(screen.getByLabelText('جوال العميل'), '0599123456');
    expect(save).toBeEnabled();
  });

  it('shows an inline retry button in the error state', async () => {
    const refetch = vi.fn();
    vi.mocked(useCustomerOverview).mockReturnValue({
      ...EMPTY_OVERVIEW,
      isError: true,
      refetch,
    } as never);
    const user = setupUser();
    render(<CustomersPageClient />);
    await user.click(screen.getByRole('button', { name: /إعادة المحاولة/ }));
    expect(refetch).toHaveBeenCalled();
  });
});
