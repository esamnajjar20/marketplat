/**
 * Tests for the batch-B fixes in MyRequestOffersPageClient and InstallmentsPageClient:
 * - "عروضي" cards use the public layout (linked request) instead of the
 *   request-owner layout ("من: [my name]", self-message button, no request link).
 * - Installments shows a loading spinner and an error state with retry instead
 *   of a false "لا توجد أقساط." during/failed fetch, and rounds the prefill.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/useUnifiedFilters', () => ({ useUnifiedFilters: vi.fn() }));
vi.mock('@/hooks/queries/useRequests', () => ({ useMyRequestOffers: vi.fn() }));
vi.mock('@/hooks/mutations/useRequestMutations', () => ({ useWithdrawRequestOffer: vi.fn() }));
vi.mock('@/hooks/queries/useInstallments', () => ({ useInstallmentsOverview: vi.fn() }));
vi.mock('@/hooks/mutations/useInstallmentMutations', () => ({ usePayInstallment: vi.fn() }));

const cardProps: any[] = [];
vi.mock('@/components/requests/RequestOfferCard', () => ({
  RequestOfferCard: (props: any) => {
    cardProps.push(props);
    return <div data-testid={`offer-${props.offer.id}`} />;
  },
}));
vi.mock('@/components/requests/RequestListSkeleton', () => ({
  RequestListSkeleton: () => <div data-testid="skeleton" />,
}));
vi.mock('@/components/shared/filters/FilterChipGroup', () => ({
  FilterChipGroup: () => <div />,
}));
vi.mock('@/components/shared/feedback/EmptyState', () => ({
  EmptyState: ({ title, action }: any) => <div><h3>{title}</h3>{action}</div>,
}));
vi.mock('@/components/shared/feedback/LoadingSpinner', () => ({
  LoadingSpinner: () => <div data-testid="loading-spinner" />,
}));
vi.mock('@/components/shared/ui/Pagination', () => ({
  Pagination: () => <nav />,
}));
vi.mock('@/components/shared/feedback/ConfirmDialog', () => ({
  ConfirmDialog: () => null,
}));

import MyRequestOffersPage from '@/components/requests/MyRequestOffersPageClient';
import InstallmentsPage from '@/components/sales/InstallmentsPageClient';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { useMyRequestOffers } from '@/hooks/queries/useRequests';
import { useWithdrawRequestOffer } from '@/hooks/mutations/useRequestMutations';
import { useInstallmentsOverview } from '@/hooks/queries/useInstallments';
import { usePayInstallment } from '@/hooks/mutations/useInstallmentMutations';

const overview = useInstallmentsOverview as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  cardProps.length = 0;
  (useUnifiedFilters as ReturnType<typeof vi.fn>).mockReturnValue({
    params: new URLSearchParams(''),
    update: vi.fn(),
  });
  (useMyRequestOffers as ReturnType<typeof vi.fn>).mockReturnValue({
    data: { data: [{ id: 'o1', requestId: 'r1', status: 'PENDING' }], meta: { pagination: { totalPages: 1 } } },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  (useWithdrawRequestOffer as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), isPending: false });
  (usePayInstallment as ReturnType<typeof vi.fn>).mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}) });
});

describe('MyRequestOffersPage card context', () => {
  it('renders offers with the public (request-linked) card layout, not the request-owner layout', () => {
    render(<MyRequestOffersPage />);
    expect(screen.getByTestId('offer-o1')).toBeInTheDocument();
    expect(cardProps[0]?.context).toBe('public');
  });
});

describe('InstallmentsPage fetch states', () => {
  it('shows a spinner while loading instead of a false empty state', () => {
    overview.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    render(<InstallmentsPage />);
    expect(screen.getByTestId('loading-spinner')).toBeInTheDocument();
    expect(screen.queryByText('لا توجد أقساط.')).not.toBeInTheDocument();
  });

  it('shows an error state with retry instead of a false empty state', async () => {
    const user = setupUser();
    const refetch = vi.fn();
    overview.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    render(<InstallmentsPage />);
    expect(screen.getByText('تعذّر تحميل الأقساط')).toBeInTheDocument();
    expect(screen.queryByText('لا توجد أقساط.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('allows paying the rounded remainder even when binary subtraction is slightly lower', async () => {
    const user = setupUser();
    const mutateAsync = vi.fn().mockResolvedValue({});
    (usePayInstallment as ReturnType<typeof vi.fn>).mockReturnValue({ mutateAsync });
    overview.mockReturnValue({
      data: {
        overdue: [{ id: 'i1', installmentNo: 1, dueDate: '2026-01-01', amount: 0.3, paidAmount: 0.1, sale: { buyerName: 'سامي' } }],
        upcoming: [],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<InstallmentsPage />);
    // 0.3 - 0.1 = 0.19999999999999998 as a raw float; the input must show 0.2.
    expect(screen.getByRole('spinbutton', { name: /مبلغ دفعة القسط 1/ })).toHaveValue(0.2);
    await user.click(screen.getByRole('button', { name: 'دفع القسط' }));
    expect(mutateAsync).toHaveBeenCalledWith({ id: 'i1', amount: 0.2 });
  });
});
