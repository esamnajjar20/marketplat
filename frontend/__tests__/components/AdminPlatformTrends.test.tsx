/**
 * __tests__/components/AdminPlatformTrends.test.tsx
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdminPlatformTrends } from '@/components/admin/AdminPlatformTrends';
import { useAdminPlatformTrends } from '@/hooks/queries/useAdmin';

vi.mock('@/hooks/queries/useAdmin', () => ({
  useAdminPlatformTrends: vi.fn(),
}));

vi.mock('@/lib/formatters', () => ({
  formatNumber: (n: number) => String(n),
}));

// TODO(2026-10-16): un-skip after updating loading-state assertions to match unified loading system (1f2c898a)
describe('AdminPlatformTrends', () => {
  beforeEach(() => {
    vi.mocked(useAdminPlatformTrends).mockReturnValue({
      data: {
        series: [
          { date: '2026-01-01', users: 10, ads: 5, reports: 1 },
          { date: '2026-01-02', users: 12, ads: 7, reports: 0 },
        ],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
  });

  it('shows loading', () => {
    vi.mocked(useAdminPlatformTrends).mockReturnValue({
      isLoading: true,
      isError: false,
      data: undefined,
      refetch: vi.fn(),
    } as never);
    render(<AdminPlatformTrends />);
    // LoadingState announces via role=status (aria-label only when the label is hidden).
    expect(screen.getByRole('status')).toHaveTextContent('جارٍ التحميل');
  });

  it('shows error state', () => {
    vi.mocked(useAdminPlatformTrends).mockReturnValue({
      isLoading: false,
      isError: true,
      data: null,
      refetch: vi.fn(),
    } as never);
    render(<AdminPlatformTrends />);
    expect(document.body.textContent).toMatch(/تعذّر|خطأ|إعادة/);
  });

  it('renders range controls', () => {
    render(<AdminPlatformTrends />);
    expect(screen.getByText('7 أيام')).toBeInTheDocument();
    expect(screen.getByText('30 يوماً')).toBeInTheDocument();
  });

  it('marks the active range and metric buttons with aria-pressed', () => {
    render(<AdminPlatformTrends />);
    // Default state: 30 يوماً range and مستخدمون جدد metric.
    expect(screen.getByText('30 يوماً')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('7 أيام')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('مستخدمون جدد')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('بلاغات')).toHaveAttribute('aria-pressed', 'false');
  });

  it('exposes the bar chart as an accessible img with a summary', () => {
    render(<AdminPlatformTrends />);
    const chart = screen.getByRole('img');
    expect(chart).toHaveAccessibleName(/مستخدمون جدد/);
    expect(chart).toHaveAccessibleName(/الإجمالي/);
  });

  it('VISUAL-BATCH6-01: bar wrappers carry h-full so percentage bar heights resolve (blank-chart regression)', () => {
    const { container } = render(<AdminPlatformTrends />);
    const bars = container.querySelectorAll('[role="img"] > div');
    expect(bars.length).toBeGreaterThan(0);
    bars.forEach((wrapper) => expect(wrapper.className).toContain('h-full'));
  });

  it('shows an explicit empty message instead of a blank chart when the series is empty', () => {
    vi.mocked(useAdminPlatformTrends).mockReturnValue({
      data: { series: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    render(<AdminPlatformTrends />);
    expect(screen.getByText('لا توجد بيانات لهذه الفترة بعد')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
