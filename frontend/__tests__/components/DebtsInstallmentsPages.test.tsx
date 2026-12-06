/**
 * Unit tests for DebtsPageClient and InstallmentsPageClient.
 * Place under: frontend/__tests__/components/DebtsInstallmentsPages.test.tsx
 * Run: npx vitest run __tests__/components/DebtsInstallmentsPages.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/shared/NavigationProgress', () => ({ signalNavigationStart: vi.fn() }));
vi.mock('@/hooks/queries/useDebts', () => ({ useDebts: vi.fn() }));
vi.mock('@/hooks/queries/useInstallments', () => ({ useInstallmentsOverview: vi.fn() }));
vi.mock('@/hooks/mutations/useInstallmentMutations', () => ({ usePayInstallment: vi.fn() }));
vi.mock('@/lib/whatsapp', () => ({ buildWhatsAppUrl: vi.fn(() => 'https://wa.me/mock') }));
vi.mock('@/lib/openExternal', () => ({ openExternal: vi.fn() }));
vi.mock('@/components/shared/feedback/LoadingGate', () => ({
  LoadingGate: ({ fallback }: any) => <>{fallback}</>,
}));
vi.mock('@/components/shared/ui/Skeleton', () => ({ Skeleton: () => <div data-testid="skeleton" /> }));

import DebtsPage from '@/components/sales/DebtsPageClient';
import InstallmentsPage from '@/components/sales/InstallmentsPageClient';
import { useDebts } from '@/hooks/queries/useDebts';
import { useInstallmentsOverview } from '@/hooks/queries/useInstallments';
import { usePayInstallment } from '@/hooks/mutations/useInstallmentMutations';
import { openExternal } from '@/lib/openExternal';

const debts = useDebts as ReturnType<typeof vi.fn>;
const overview = useInstallmentsOverview as ReturnType<typeof vi.fn>;
const payInstallment = usePayInstallment as ReturnType<typeof vi.fn>;

const debtRow = {
  id: 's1', buyerName: 'محمد', buyerPhone: '0598000111', entityTitle: 'شاي',
  invoiceNumber: 'INV-1', dueAmount: 75,
};

beforeEach(() => {
  vi.clearAllMocks();
  debts.mockReturnValue({
    data: {
      debts: { rows: [debtRow], page: 1, totalPages: 1, totalCount: 1, hasPrevPage: false, hasNextPage: false },
      failures: { debts: false },
    },
    isLoading: false,
    isError: false,
    isFetching: false,
  });
  overview.mockReturnValue({
    data: {
      overdue: [{ id: 'i1', installmentNo: 2, dueDate: '2026-01-01', amount: 100, paidAmount: 30, sale: { buyerName: 'سامي' } }],
      upcoming: [],
    },
  });
  payInstallment.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}) });
});

describe('DebtsPage', () => {
  it('renders the debt card and sends a WhatsApp reminder', async () => {
    const user = setupUser();
    render(<DebtsPage />);
    expect(screen.getByText('محمد')).toBeInTheDocument();
    expect(screen.getByText(/شاي · INV-1/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تذكير واتساب' }));
    expect(openExternal).toHaveBeenCalledWith('https://wa.me/mock');
  });

  it('shows loading skeletons, the error note and the empty note', () => {
    debts.mockReturnValue({ data: undefined, isLoading: true, isError: false, isFetching: false });
    const { rerender } = render(<DebtsPage />);
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    debts.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false });
    rerender(<DebtsPage />);
    expect(screen.getByText('تعذر تحميل الديون.')).toBeInTheDocument();
    debts.mockReturnValue({
      data: { debts: { rows: [], page: 1, totalPages: 1, totalCount: 0, hasPrevPage: false, hasNextPage: false }, failures: { debts: false } },
      isLoading: false, isError: false, isFetching: false,
    });
    rerender(<DebtsPage />);
    expect(screen.getByText('لا توجد ديون مستحقة.')).toBeInTheDocument();
  });

  it('treats a partial debts failure as an error', () => {
    debts.mockReturnValue({
      data: { debts: { rows: [debtRow], page: 1, totalPages: 1, totalCount: 1, hasPrevPage: false, hasNextPage: false }, failures: { debts: true } },
      isLoading: false, isError: false, isFetching: false,
    });
    render(<DebtsPage />);
    expect(screen.getByText('تعذر تحميل الديون.')).toBeInTheDocument();
  });

  it('paginates when there are more pages', async () => {
    const user = setupUser();
    debts.mockReturnValue({
      data: { debts: { rows: [debtRow], page: 1, totalPages: 3, totalCount: 41, hasPrevPage: false, hasNextPage: true }, failures: { debts: false } },
      isLoading: false, isError: false, isFetching: false,
    });
    render(<DebtsPage />);
    expect(screen.getByText(/صفحة 1 من 3 · 41 دينًا/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'التالي' }));
    expect(debts).toHaveBeenCalledWith({ page: 2, limit: 20 });
  });
});

describe('InstallmentsPage', () => {
  it('groups overdue and upcoming installments', () => {
    render(<InstallmentsPage />);
    expect(screen.getByText('متأخرة')).toBeInTheDocument();
    expect(screen.getByText('قادمة')).toBeInTheDocument();
    expect(screen.getByText('سامي')).toBeInTheDocument();
    expect(screen.getByText(/قسط 2/)).toBeInTheDocument();
    expect(screen.getByText('لا توجد أقساط.')).toBeInTheDocument();
  });

  it('prefills the remaining amount and pays the installment', async () => {
    const user = setupUser();
    const mutateAsync = vi.fn().mockResolvedValue({});
    payInstallment.mockReturnValue({ mutateAsync });
    render(<InstallmentsPage />);
    const input = screen.getByDisplayValue('70');
    expect(input).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '50' } });
    await user.click(screen.getByRole('button', { name: 'دفع القسط' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: 'i1', amount: 50 }));
  });

  it('disables payment for a non-positive amount', () => {
    render(<InstallmentsPage />);
    fireEvent.change(screen.getByDisplayValue('70'), { target: { value: '0' } });
    expect(screen.getByRole('button', { name: 'دفع القسط' })).toBeDisabled();
  });
});
