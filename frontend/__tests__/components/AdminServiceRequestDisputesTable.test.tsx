/**
 * __tests__/components/AdminServiceRequestDisputesTable.test.tsx
 *
 * Coverage targets:
 *  - Passes the URL page param to the disputes query (was hard-coded to
 *    page 1, which made disputes past the first page unreachable).
 *  - Renders Pagination when the backend reports more than one page.
 *  - Hides Pagination on a single page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdminServiceRequestDisputesTable } from '@/components/admin/AdminServiceRequestDisputesTable';
import { useAdminServiceRequestDisputes } from '@/hooks/queries/useAdmin';
import { useAdminResolveServiceRequestDispute } from '@/hooks/mutations/useAdminMutations';

vi.mock('@/hooks/queries/useAdmin', () => ({
  useAdminServiceRequestDisputes: vi.fn(),
}));

vi.mock('@/hooks/mutations/useAdminMutations', () => ({
  useAdminResolveServiceRequestDispute: vi.fn(),
}));

vi.mock('@/components/shared/skeletons/TableSkeleton', () => ({
  TableSkeleton: () => <div data-testid="skeleton" />,
}));

vi.mock('@/components/admin/AdminServiceRequestDisputeRow', () => ({
  AdminServiceRequestDisputeRow: ({ row }: { row: { id: string } }) => (
    <tr><td>{row.id}</td></tr>
  ),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

const ROW = {
  id: 'd1',
  status: 'DISPUTED',
  disputeReason: 'سبب',
  disputedAt: '2026-01-01T00:00:00.000Z',
  customer: { id: 'u1', name: 'عميل' },
  listing: null,
};

function mockQuery({ totalPages = 1 }: { totalPages?: number } = {}) {
  vi.mocked(useAdminServiceRequestDisputes).mockReturnValue({
    data: { data: [ROW], meta: { pagination: { totalPages } } },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  } as never);
  vi.mocked(useAdminResolveServiceRequestDispute).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
}

describe('AdminServiceRequestDisputesTable', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockQuery();
  });

  it('defaults to page 1 when the URL has no page param', () => {
    render(<AdminServiceRequestDisputesTable />);
    expect(vi.mocked(useAdminServiceRequestDisputes)).toHaveBeenCalledWith({ page: 1, limit: 50 });
  });

  it('passes a valid URL page param to the query', () => {
    mockSearchParams = new URLSearchParams('page=3');
    render(<AdminServiceRequestDisputesTable />);
    expect(vi.mocked(useAdminServiceRequestDisputes)).toHaveBeenCalledWith({ page: 3, limit: 50 });
  });

  it('clamps a malformed page param back to 1', () => {
    mockSearchParams = new URLSearchParams('page=abc');
    render(<AdminServiceRequestDisputesTable />);
    expect(vi.mocked(useAdminServiceRequestDisputes)).toHaveBeenCalledWith({ page: 1, limit: 50 });
  });

  it('renders pagination when the backend reports multiple pages', () => {
    mockQuery({ totalPages: 4 });
    render(<AdminServiceRequestDisputesTable />);
    expect(screen.getByRole('navigation', { name: 'التنقل بين الصفحات' })).toBeDefined();
  });

  it('hides pagination on a single page', () => {
    render(<AdminServiceRequestDisputesTable />);
    expect(screen.queryByRole('navigation', { name: 'التنقل بين الصفحات' })).toBeNull();
  });
});
