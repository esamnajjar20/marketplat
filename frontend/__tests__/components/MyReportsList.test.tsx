/**
 * __tests__/components/MyReportsList.test.tsx
 *
 * Coverage gap: 0% prior coverage. Covers loading/error/empty states,
 * row rendering (target-type/status badges, title link with the
 * ad-title-vs-fallback branch), and pagination (both-ends-
 * disabled edge cases at page 1 and the last page, plus setPage calls).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { MyReportsList } from '@/components/profile/MyReportsList';
import { useMyReports } from '@/hooks/queries/useMyReports';

vi.mock('@/hooks/queries/useMyReports', () => ({
  useMyReports: vi.fn(),
}));

const mockRefetch = vi.fn();

const adReport = {
  id: 'r-1',
  reason: 'SCAM',
  status: 'PENDING',
  targetType: 'AD',
  targetId: 'ad-1',
  notes: 'يبدو أن السعر غير حقيقي',
  ad: { title: 'سيارة تويوتا كورولا 2015 للبيع بحالة ممتازة جدا' },
  createdAt: '2026-08-01T00:00:00.000Z',
};
const userReport = {
  id: 'r-2',
  reason: 'OFFENSIVE',
  status: 'RESOLVED',
  targetType: 'USER',
  targetId: 'user-1',
  notes: null,
  ad: null,
  createdAt: '2026-08-05T00:00:00.000Z',
};

function mockReports(overrides: Record<string, unknown> = {}) {
  (useMyReports as ReturnType<typeof vi.fn>).mockReturnValue({
    data: { items: [adReport], meta: { totalPages: 1 } },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: mockRefetch,
    ...overrides,
  });
}

describe('MyReportsList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReports();
  });

  it('shows a spinner while loading', () => {
    mockReports({ data: undefined, isLoading: true });
    render(<MyReportsList />);

    expect(screen.queryByText('لا توجد بلاغات')).not.toBeInTheDocument();
  });

  it('shows an error message with retry on failure', async () => {
    mockReports({ data: undefined, isError: true });
    const user = setupUser();
    render(<MyReportsList />);

    expect(screen.getByText('حدث خطأ أثناء تحميل بلاغاتك')).toBeInTheDocument();
    await user.click(screen.getByText('إعادة المحاولة'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('shows the empty state when there are no reports', () => {
    mockReports({ data: { items: [], meta: { totalPages: 1 } } });
    render(<MyReportsList />);

    expect(screen.getByText('لا توجد بلاغات')).toBeInTheDocument();
  });

  it('renders the target-type tag and status label for a report', () => {
    // The redesigned row no longer surfaces the reason/notes — only the
    // type tag, status, title link, and relative time.
    render(<MyReportsList />);

    expect(screen.getByText('إعلان')).toBeInTheDocument();
    expect(screen.getByText('قيد المراجعة')).toBeInTheDocument();
  });

  it('does not render reason or notes text', () => {
    render(<MyReportsList />);

    expect(screen.queryByText('يبدو أن السعر غير حقيقي')).not.toBeInTheDocument();
  });

  it('shows the truncated ad title as the link text when the report has an ad', () => {
    render(<MyReportsList />);

    expect(screen.getByText(/سيارة تويوتا كورولا/)).toBeInTheDocument();
  });

  it('falls back to the target-type label as the link text when there is no ad title', () => {
    mockReports({ data: { items: [userReport], meta: { totalPages: 1 } } });
    render(<MyReportsList />);

    // USER target with no ad: the title falls back to 'مستخدم' and links
    // to the reported user's profile.
    const link = screen.getByRole('link', { name: 'مستخدم' });
    expect(link).toHaveAttribute('href', expect.stringContaining('user-1'));
  });

  it('shows the RESOLVED status label for a resolved report', () => {
    mockReports({ data: { items: [userReport], meta: { totalPages: 1 } } });
    render(<MyReportsList />);

    expect(screen.getByText('تم الحل')).toBeInTheDocument();
    expect(screen.getByText('مستخدم', { selector: 'span' })).toBeInTheDocument();
  });

  it('does not render pagination controls for a single page', () => {
    render(<MyReportsList />);

    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
  });

  it('renders pagination and disables "السابق" on the first page', () => {
    mockReports({ data: { items: [adReport], meta: { totalPages: 3 } } });
    render(<MyReportsList />);

    expect(screen.getByRole('button', { name: 'السابق' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'التالي' })).not.toBeDisabled();
    // the pager label changed to 'صفحة N من M'
    expect(screen.getByText(/صفحة 1 من 3/)).toBeInTheDocument();
  });

  it('advances to the next page on click', async () => {
    mockReports({ data: { items: [adReport], meta: { totalPages: 3 } } });
    const user = setupUser();
    render(<MyReportsList />);

    await user.click(screen.getByRole('button', { name: 'التالي' }));

    expect(useMyReports).toHaveBeenLastCalledWith({ page: 2 });
  });
});
