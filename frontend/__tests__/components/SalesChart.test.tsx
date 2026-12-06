/**
 * Unit tests for SalesChart.
 * Place under: frontend/__tests__/components/SalesChart.test.tsx
 * Run: npx vitest run __tests__/components/SalesChart.test.tsx
 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/hooks/queries/useSales', () => ({ useSalesChart: vi.fn() }));
vi.mock('@/components/shared/filters/FilterChipGroup', () => ({
  FilterChipGroup: ({ label, options, onChange }: any) => (
    <div data-testid={`chips-${label}`}>
      {options.map((o: any) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  ),
}));
vi.mock('@/components/shared/feedback/LoadingGate', () => ({
  LoadingGate: ({ fallback }: any) => <>{fallback}</>,
}));
vi.mock('@/components/shared/ui/Skeleton', () => ({
  Skeleton: () => <div data-testid="skeleton" />,
}));

import { SalesChart } from '@/components/sales/SalesChart';
import { useSalesChart } from '@/hooks/queries/useSales';

const chart = useSalesChart as ReturnType<typeof vi.fn>;

const points = [
  { date: '2026-12-01', revenue: 100, paid: 80, due: 20, count: 3 },
  { date: '2026-12-02', revenue: 200, paid: 200, due: 0, count: 5 },
];

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:csv');
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  chart.mockReturnValue({ data: points, isLoading: false, isError: false });
});

describe('SalesChart', () => {
  it('renders totals for the three series and the chart', () => {
    render(<SalesChart />);
    expect(screen.getByText('أداء المبيعات')).toBeInTheDocument();
    expect(screen.getByText('الإيرادات')).toBeInTheDocument();
    expect(screen.getByText('المدفوع')).toBeInTheDocument();
    expect(screen.getByText('الديون')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'رسم بياني للمبيعات' })).toBeInTheDocument();
    expect(screen.getByText(/300/)).toBeInTheDocument();
  });

  it('passes no range on the default view', () => {
    render(<SalesChart />);
    expect(chart).toHaveBeenCalledWith('day', undefined);
  });

  it('switches the aggregation period', async () => {
    const user = setupUser();
    render(<SalesChart />);
    await user.click(screen.getByRole('button', { name: 'شهري' }));
    expect(chart).toHaveBeenCalledWith('month', undefined);
  });

  it('builds a from-only range for اليوم', async () => {
    const user = setupUser();
    render(<SalesChart />);
    await user.click(screen.getByRole('button', { name: 'اليوم' }));
    const lastCall = chart.mock.calls.at(-1);
    expect(lastCall?.[1]?.from).toBeTruthy();
    expect(lastCall?.[1]?.to).toBeUndefined();
  });

  it('shows custom date inputs and ignores a reversed range', async () => {
    const user = setupUser();
    render(<SalesChart />);
    await user.click(screen.getByRole('button', { name: 'مخصص' }));
    expect(screen.getByText('من')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/من/), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText(/إلى/), { target: { value: '2026-12-01' } });
    expect(chart.mock.calls.at(-1)?.[1]).toBeUndefined();
    fireEvent.change(screen.getByLabelText(/إلى/), { target: { value: '2026-12-20' } });
    expect(chart.mock.calls.at(-1)?.[1]?.to).toBeTruthy();
  });

  it('shows the loading skeleton, error note and empty note', () => {
    chart.mockReturnValue({ data: [], isLoading: true, isError: false });
    const { rerender } = render(<SalesChart />);
    expect(screen.getByTestId('skeleton')).toBeInTheDocument();
    chart.mockReturnValue({ data: [], isLoading: false, isError: true });
    rerender(<SalesChart />);
    expect(screen.getByText('تعذر تحميل الرسم البياني.')).toBeInTheDocument();
    chart.mockReturnValue({ data: [], isLoading: false, isError: false });
    rerender(<SalesChart />);
    expect(screen.getByText('لا توجد بيانات كافية بعد.')).toBeInTheDocument();
  });

  it('exports the visible points as CSV', async () => {
    const user = setupUser();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<SalesChart />);
    await user.click(screen.getByRole('button', { name: /CSV/ }));
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
  });
});
