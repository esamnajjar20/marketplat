/**
 * Unit tests for RequestsPageClient.
 * Place under: frontend/__tests__/components/requests/RequestsPageClient.test.tsx
 * Run: npx vitest run __tests__/components/requests/RequestsPageClient.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/useUnifiedFilters', () => ({ useUnifiedFilters: vi.fn() }));
vi.mock('@/hooks/queries/useRequests', () => ({ useOpenRequests: vi.fn() }));
vi.mock('@/components/requests/RequestCard', () => ({
  RequestCard: ({ request }: any) => <article data-testid={`req-${request.id}`}>{request.title}</article>,
}));
vi.mock('@/components/requests/RequestFilters', () => ({
  RequestFilters: ({ sort, totalLabel }: any) => (
    <div data-testid="filters" data-sort={sort}>{totalLabel ?? ''}</div>
  ),
}));
vi.mock('@/components/requests/RequestListSkeleton', () => ({
  RequestListSkeleton: () => <div data-testid="skeleton" />,
}));
vi.mock('@/components/shared/filters/FilterChipGroup', () => ({
  FilterChipGroup: ({ options, onChange }: any) => (
    <div>
      {options.map((o: any) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  ),
}));
vi.mock('@/components/shared/feedback/OfflineQueryFallback', () => ({
  OfflineQueryFallback: ({ fallback }: { fallback: ReactNode }) => <>{fallback}</>,
}));
vi.mock('@/components/shared/feedback/ListDataStatus', () => ({ ListDataStatus: () => null }));
vi.mock('@/components/shared/feedback/EmptyState', () => ({
  EmptyState: ({ title, description, action }: any) => (
    <div><h3>{title}</h3><p>{description}</p>{action}</div>
  ),
}));
vi.mock('@/components/shared/ui/Pagination', () => ({
  Pagination: ({ totalPages, currentPage }: any) => (
    <nav data-testid="pagination" data-total={totalPages} data-page={currentPage} />
  ),
}));

import { RequestsPageClient } from '@/components/requests/RequestsPageClient';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { useOpenRequests } from '@/hooks/queries/useRequests';

const mockUpdateMany = vi.fn();
const mockClear = vi.fn();
const mockRefetch = vi.fn();

function mockUrl(queryString = '') {
  (useUnifiedFilters as ReturnType<typeof vi.fn>).mockReturnValue({
    params: new URLSearchParams(queryString),
    updateMany: mockUpdateMany,
    clear: mockClear,
  });
}

function mockQuery(state: Partial<{ data: any; isLoading: boolean; isFetching: boolean; isError: boolean }> = {}) {
  (useOpenRequests as ReturnType<typeof vi.fn>).mockReturnValue({
    data: state.data,
    isLoading: state.isLoading ?? false,
    isFetching: state.isFetching ?? false,
    isError: state.isError ?? false,
    refetch: mockRefetch,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUrl();
  mockQuery({ data: { data: [{ id: 'r1', title: 'طلب أول' }], meta: { pagination: { totalPages: 3, total: 41 } } } });
});

describe('RequestsPageClient', () => {
  it('renders the hero links and the items grid', () => {
    render(<RequestsPageClient params={{} as never} />);
    expect(screen.getByRole('link', { name: /أضف طلبًا/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'طلباتي' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'عروضي' })).toBeInTheDocument();
    expect(screen.getByTestId('req-r1')).toBeInTheDocument();
    expect(screen.getByTestId('pagination')).toHaveAttribute('data-total', '3');
  });

  it('passes the total label to the filters bar', () => {
    render(<RequestsPageClient params={{} as never} />);
    expect(screen.getByTestId('filters')).toHaveTextContent('41 طلب مفتوح');
  });

  it('shows the skeleton while loading with no data', () => {
    mockQuery({ data: undefined, isLoading: true });
    render(<RequestsPageClient params={{} as never} />);
    expect(screen.getByTestId('skeleton')).toBeInTheDocument();
  });

  it('shows the error state with a working retry', async () => {
    const user = setupUser();
    mockQuery({ data: undefined, isError: true });
    render(<RequestsPageClient params={{} as never} />);
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the plain empty state without filters', () => {
    mockQuery({ data: { data: [] } });
    render(<RequestsPageClient params={{} as never} />);
    expect(screen.getByText('لا طلبات مفتوحة بعد')).toBeInTheDocument();
    expect(screen.getByText(/كن أول من ينشر طلبًا/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'مسح الفلاتر' })).not.toBeInTheDocument();
  });

  it('describes the active filters in the empty state and clears them', async () => {
    const user = setupUser();
    mockUrl('type=PRODUCT&city=غزة&q=كرسي');
    mockQuery({ data: { data: [] } });
    render(<RequestsPageClient params={{} as never} />);
    expect(screen.getByText('لا طلبات مطابقة')).toBeInTheDocument();
    expect(screen.getByText(/نوع «منتج»/)).toBeInTheDocument();
    expect(screen.getByText(/مدينة «غزة»/)).toBeInTheDocument();
    expect(screen.getByText(/بحث «كرسي»/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'مسح الفلاتر' }));
    expect(mockClear).toHaveBeenCalledWith([], 'push');
  });

  it('updates the type filter and drops serviceTypeId for non-service types', async () => {
    const user = setupUser();
    render(<RequestsPageClient params={{} as never} />);
    await user.click(screen.getByRole('button', { name: 'منتجات' }));
    expect(mockUpdateMany).toHaveBeenCalledWith(
      { type: 'PRODUCT', serviceTypeId: null },
      { mode: 'push' },
    );
  });

  it('falls back to newest sort for unknown values and keeps valid ones', () => {
    mockUrl('sort=garbage');
    render(<RequestsPageClient params={{} as never} />);
    expect((useOpenRequests as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].sort).toBe('newest');
    mockUrl('sort=expiring');
    render(<RequestsPageClient params={{} as never} />);
    expect((useOpenRequests as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].sort).toBe('expiring');
  });

  it('clamps an invalid page param to page 1', () => {
    mockUrl('page=-4');
    render(<RequestsPageClient params={{} as never} />);
    expect((useOpenRequests as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].page).toBe(1);
  });
});
