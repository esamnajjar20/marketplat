/**
 * QueryRetryCard unit tests — unified error/offline retry card.
 * Covers tone semantics (OFFLINE-A11Y-01: offline is role=status, errors are
 * role=alert), the optional retry button, and footer/description rendering.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';

describe('QueryRetryCard', () => {
  it('renders the title and description', () => {
    render(<QueryRetryCard title="تعذر تحميل النتائج" description="حدث خطأ غير متوقع" />);
    expect(screen.getByText('تعذر تحميل النتائج')).toBeInTheDocument();
    expect(screen.getByText('حدث خطأ غير متوقع')).toBeInTheDocument();
  });

  it('uses role=alert with assertive live region for the error tone (default)', () => {
    render(<QueryRetryCard title="فشل" />);
    const region = screen.getByRole('alert');
    expect(region).toHaveAttribute('aria-live', 'assertive');
  });

  it('OFFLINE-A11Y-01: offline tone is a polite status notice, not an alert', () => {
    render(<QueryRetryCard title="لا يوجد اتصال" tone="offline" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
  });

  it('warning tone keeps alert semantics', () => {
    render(<QueryRetryCard title="تحذير" tone="warning" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renders the retry button with the default Arabic label and calls onRetry', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<QueryRetryCard title="فشل" onRetry={onRetry} />);
    const button = screen.getByRole('button', { name: 'إعادة المحاولة' });
    await user.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('supports a custom retry label', () => {
    render(<QueryRetryCard title="فشل" onRetry={() => {}} retryLabel="حاول مجدداً" />);
    expect(screen.getByRole('button', { name: 'حاول مجدداً' })).toBeInTheDocument();
  });

  it('omits the button entirely when onRetry is not provided', () => {
    render(<QueryRetryCard title="فشل" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders footer content when provided', () => {
    render(<QueryRetryCard title="فشل" footer={<a href="/offline">الصفحات المتاحة أوفلاين</a>} />);
    expect(screen.getByText('الصفحات المتاحة أوفلاين')).toBeInTheDocument();
  });

  it('renders a custom icon instead of the tone default', () => {
    render(<QueryRetryCard title="فشل" icon={<span data-testid="custom-icon">!</span>} />);
    expect(screen.getByTestId('custom-icon')).toBeInTheDocument();
  });

  it('compact size applies the smaller paddings/widths', () => {
    render(<QueryRetryCard title="فشل" size="compact" />);
    expect(screen.getByRole('alert').className).toContain('max-w-sm');
  });
});
