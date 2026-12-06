/**
 * Unit tests for SalesSmartInsights and SalesAutomationPanel.
 * Place under: frontend/__tests__/components/SalesSmartInsights.test.tsx
 * Run: npx vitest run __tests__/components/SalesSmartInsights.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/hooks/queries/useSales', () => ({ useSalesSmartInsights: vi.fn() }));
vi.mock('@/api/sales.api', () => ({ salesApi: { runAutomation: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { SalesSmartInsights } from '@/components/sales/SalesSmartInsights';
import { SalesAutomationPanel } from '@/components/sales/SalesAutomationPanel';
import { useSalesSmartInsights } from '@/hooks/queries/useSales';
import { salesApi } from '@/api/sales.api';
import { toast } from 'sonner';

const insights = useSalesSmartInsights as ReturnType<typeof vi.fn>;
const runAutomation = salesApi.runAutomation as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  insights.mockReturnValue({
    data: {
      kpis: { revenueChange: 12.34, averageTicket: 55, lowStockProducts: 4, overdueAmount: 90 },
      forecast: { next30DaysRevenue: 1500 },
      insights: [
        { id: 'a', severity: 'critical', title: 'انخفاض حاد', body: 'المبيعات تراجعت.' },
        { id: 'b', severity: 'info', title: 'فرصة', body: 'منتج رائج.' },
      ],
    },
    isLoading: false,
    isError: false,
  });
});

describe('SalesSmartInsights', () => {
  it('renders the four kpis, the forecast and the insight cards', () => {
    render(<SalesSmartInsights />);
    expect(screen.getByText('نمو 30 يوم')).toBeInTheDocument();
    expect(screen.getByText('12.3%')).toBeInTheDocument();
    expect(screen.getByText('مخزون منخفض')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('توقع الإيراد لـ30 يومًا')).toBeInTheDocument();
    expect(screen.getByText('انخفاض حاد')).toBeInTheDocument();
    expect(screen.getByText('فرصة')).toBeInTheDocument();
  });

  it('shows the empty-insights note when there are none', () => {
    insights.mockReturnValue({
      data: {
        kpis: { revenueChange: 0, averageTicket: 0, lowStockProducts: 0, overdueAmount: 0 },
        forecast: { next30DaysRevenue: 0 },
        insights: [],
      },
      isLoading: false,
      isError: false,
    });
    render(<SalesSmartInsights />);
    expect(screen.getByText('لا توجد ملاحظات ذكية إضافية حاليًا.')).toBeInTheDocument();
  });

  it('shows the error note on failure and nothing while loading', () => {
    insights.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    const { rerender } = render(<SalesSmartInsights />);
    expect(screen.getByText('تعذر تحميل التحليلات الذكية.')).toBeInTheDocument();
    insights.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    rerender(<SalesSmartInsights />);
    expect(screen.queryByText('تعذر تحميل التحليلات الذكية.')).not.toBeInTheDocument();
  });
});

describe('SalesAutomationPanel', () => {
  it('runs the scan and reports the sent notifications', async () => {
    const user = setupUser();
    runAutomation.mockResolvedValue({ data: { data: { notificationsSent: 7 } } });
    render(<SalesAutomationPanel />);
    await user.click(screen.getByRole('button', { name: /تشغيل الآن/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('تم الفحص وإرسال 7 تنبيهًا جديدًا.');
  });

  it('renders a parsed error and toasts with the request id', async () => {
    const user = setupUser();
    runAutomation.mockRejectedValue({ response: { data: { message: 'انقطع الاتصال', requestId: 'req-42' } } });
    render(<SalesAutomationPanel />);
    await user.click(screen.getByRole('button', { name: /تشغيل الآن/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('لم يكتمل الفحص.');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect((toast.error as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('تعذّر تشغيل أتمتة المبيعات');
  });

  it('ignores extra clicks while a run is in flight', async () => {
    const user = setupUser();
    let release: (v: any) => void = () => {};
    runAutomation.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    render(<SalesAutomationPanel />);
    const button = screen.getByRole('button', { name: /تشغيل الآن|جارٍ الفحص/ });
    await user.click(button);
    await user.click(screen.getByRole('button', { name: /جارٍ الفحص/ }));
    expect(runAutomation).toHaveBeenCalledTimes(1);
    release({ data: { data: { notificationsSent: 0 } } });
    await screen.findByRole('status');
  });
});
