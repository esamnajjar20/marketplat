/**
 * Unit tests for MyRequestOffersPageClient.
 * Place under: frontend/__tests__/components/requests/MyRequestOffersPageClient.test.tsx
 * Run: npx vitest run __tests__/components/requests/MyRequestOffersPageClient.test.tsx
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
vi.mock('@/components/requests/RequestOfferCard', () => ({
  RequestOfferCard: ({ offer, action }: any) => (
    <div data-testid={`offer-${offer.id}`}>{offer.id}{action}</div>
  ),
}));
vi.mock('@/components/requests/RequestListSkeleton', () => ({
  RequestListSkeleton: () => <div data-testid="skeleton" />,
}));
vi.mock('@/components/shared/filters/FilterChipGroup', () => ({
  FilterChipGroup: ({ options, onChange }: any) => (
    <div>
      {options.map((o: any) => (
        <button key={o.value || 'all'} type="button" onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  ),
}));
vi.mock('@/components/shared/feedback/EmptyState', () => ({
  EmptyState: ({ title, action }: any) => <div><h3>{title}</h3>{action}</div>,
}));
vi.mock('@/components/shared/ui/Pagination', () => ({
  Pagination: ({ totalPages }: any) => <nav data-testid="pagination" data-total={totalPages} />,
}));
vi.mock('@/components/shared/feedback/ConfirmDialog', () => ({
  ConfirmDialog: ({ open, onConfirm, title }: any) =>
    open ? (
      <div data-testid="confirm-dialog">
        <span>{title}</span>
        <button type="button" onClick={onConfirm}>تأكيد</button>
      </div>
    ) : null,
}));

import MyRequestOffersPage from '@/components/requests/MyRequestOffersPageClient';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { useMyRequestOffers } from '@/hooks/queries/useRequests';
import { useWithdrawRequestOffer } from '@/hooks/mutations/useRequestMutations';

const mockUpdate = vi.fn();
const mockRefetch = vi.fn();
const mockWithdraw = vi.fn();

function mockUrl(queryString = '') {
  (useUnifiedFilters as ReturnType<typeof vi.fn>).mockReturnValue({
    params: new URLSearchParams(queryString),
    update: mockUpdate,
  });
}

function mockQuery(state: Partial<{ data: any; isLoading: boolean; isError: boolean }> = {}) {
  (useMyRequestOffers as ReturnType<typeof vi.fn>).mockReturnValue({
    data: state.data,
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
    refetch: mockRefetch,
  });
}

const offers = [
  { id: 'o1', requestId: 'r1', status: 'PENDING' },
  { id: 'o2', requestId: 'r2', status: 'ACCEPTED' },
] as any[];

beforeEach(() => {
  vi.clearAllMocks();
  mockUrl();
  mockQuery({ data: { data: offers, meta: { pagination: { totalPages: 1 } } } });
  (useWithdrawRequestOffer as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockWithdraw, isPending: false });
});

describe('MyRequestOffersPage', () => {
  it('renders the header and offer cards (market link lives in the empty state, VISUAL-BATCH3-C4)', () => {
    render(<MyRequestOffersPage />);
    expect(screen.getByText('عروضي')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'سوق الطلبات' })).not.toBeInTheDocument();
    expect(screen.getByTestId('offer-o1')).toBeInTheDocument();
    expect(screen.getByTestId('offer-o2')).toBeInTheDocument();
  });

  it('offers withdraw only on pending offers', () => {
    render(<MyRequestOffersPage />);
    expect(screen.getAllByRole('button', { name: 'سحب' })).toHaveLength(1);
  });

  it('withdraws through the confirmation dialog', async () => {
    const user = setupUser();
    render(<MyRequestOffersPage />);
    await user.click(screen.getByRole('button', { name: 'سحب' }));
    expect(screen.getByText('سحب هذا العرض؟')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تأكيد' }));
    expect(mockWithdraw).toHaveBeenCalledWith(
      { id: 'r1', offerId: 'o1' },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('shows the skeleton while loading', () => {
    mockQuery({ data: undefined, isLoading: true });
    render(<MyRequestOffersPage />);
    expect(screen.getByTestId('skeleton')).toBeInTheDocument();
  });

  it('shows the error state with retry', async () => {
    const user = setupUser();
    mockQuery({ data: undefined, isError: true });
    render(<MyRequestOffersPage />);
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the empty state with a market link', () => {
    mockQuery({ data: { data: [] } });
    render(<MyRequestOffersPage />);
    expect(screen.getByText('لا عروض بعد')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'تصفح السوق' })).toBeInTheDocument();
  });

  it('switches the status filter and validates the query param', async () => {
    const user = setupUser();
    render(<MyRequestOffersPage />);
    await user.click(screen.getByRole('button', { name: 'مقبول' }));
    expect(mockUpdate).toHaveBeenCalledWith('status', 'ACCEPTED', { mode: 'push' });
    mockUrl('status=BOGUS');
    render(<MyRequestOffersPage />);
    expect((useMyRequestOffers as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].status).toBeUndefined();
  });
});
