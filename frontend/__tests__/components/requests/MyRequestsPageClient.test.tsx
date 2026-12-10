/**
 * Unit tests for MyRequestsPageClient.
 * Place under: frontend/__tests__/components/requests/MyRequestsPageClient.test.tsx
 * Run: npx vitest run __tests__/components/requests/MyRequestsPageClient.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/useUnifiedFilters', () => ({ useUnifiedFilters: vi.fn() }));
vi.mock('@/hooks/queries/useRequests', () => ({ useMyRequests: vi.fn() }));
vi.mock('@/components/requests/RequestCard', () => ({
  RequestCard: ({ request, showStatus }: any) => (
    <article data-testid={`req-${request.id}`} data-show-status={String(Boolean(showStatus))}>{request.title}</article>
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
  Pagination: ({ totalPages, currentPage }: any) => (
    <nav data-testid="pagination" data-total={totalPages} data-page={currentPage} />
  ),
}));

import MyRequestsPage from '@/components/requests/MyRequestsPageClient';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { useMyRequests } from '@/hooks/queries/useRequests';

const mockUpdate = vi.fn();
const mockRefetch = vi.fn();

function mockUrl(queryString = '') {
  (useUnifiedFilters as ReturnType<typeof vi.fn>).mockReturnValue({
    params: new URLSearchParams(queryString),
    update: mockUpdate,
  });
}

function mockQuery(state: Partial<{ data: any; isLoading: boolean; isError: boolean }> = {}) {
  (useMyRequests as ReturnType<typeof vi.fn>).mockReturnValue({
    data: state.data,
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
    refetch: mockRefetch,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUrl();
  mockQuery({ data: { data: [{ id: 'r1', title: 'طلبي الأول' }], meta: { pagination: { totalPages: 2 } } } });
});

describe('MyRequestsPage', () => {
  it('renders the header, the new-request link and cards with status badges', () => {
    render(<MyRequestsPage />);
    expect(screen.getByText('طلباتي')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'طلب جديد' })).toBeInTheDocument();
    expect(screen.getByTestId('req-r1')).toHaveAttribute('data-show-status', 'true');
    expect(screen.getByTestId('pagination')).toHaveAttribute('data-total', '2');
  });

  it('shows the skeleton while loading', () => {
    mockQuery({ data: undefined, isLoading: true });
    render(<MyRequestsPage />);
    expect(screen.getByTestId('skeleton')).toBeInTheDocument();
  });

  it('shows the error state with a working retry', async () => {
    const user = setupUser();
    mockQuery({ data: undefined, isError: true });
    render(<MyRequestsPage />);
    expect(screen.getByText('تعذّر التحميل')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the empty state with a publish link', () => {
    mockQuery({ data: { data: [] } });
    render(<MyRequestsPage />);
    expect(screen.getByText('لا طلبات هنا')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'نشر طلب' })).toBeInTheDocument();
  });

  it('offers to clear the status filter instead of publishing when the filter has no matches', async () => {
    const user = setupUser();
    mockUrl('status=CANCELLED');
    mockQuery({ data: { data: [] } });
    render(<MyRequestsPage />);
    expect(screen.getByText('لا طلبات بهذه الحالة')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'نشر طلب' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'عرض كل الطلبات' }));
    expect(mockUpdate).toHaveBeenCalledWith('status', null, { mode: 'push' });
  });

  it('switches the status tab through the filter store', async () => {
    const user = setupUser();
    render(<MyRequestsPage />);
    await user.click(screen.getByRole('button', { name: 'مفتوح' }));
    expect(mockUpdate).toHaveBeenCalledWith('status', 'OPEN', { mode: 'push' });
    await user.click(screen.getByRole('button', { name: 'الكل' }));
    expect(mockUpdate).toHaveBeenCalledWith('status', null, { mode: 'push' });
  });

  it('passes a valid status filter to the query and ignores unknown values', () => {
    mockUrl('status=CANCELLED');
    render(<MyRequestsPage />);
    expect((useMyRequests as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].status).toBe('CANCELLED');
    mockUrl('status=NOPE');
    render(<MyRequestsPage />);
    expect((useMyRequests as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].status).toBeUndefined();
  });
});
