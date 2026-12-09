/**
 * Unit tests for SalesSummary and SalesCompareCard.
 * Place under: frontend/__tests__/components/SalesSummaryCards.test.tsx
 * Run: npx vitest run __tests__/components/SalesSummaryCards.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/hooks/queries/useSales', () => ({
  useSalesCostSettings: vi.fn(),
  useSalesCompare: vi.fn(),
}));

import { SalesSummary } from '@/components/sales/SalesSummary';
import { SalesCompareCard } from '@/components/sales/SalesCompareCard';
import { useSalesCostSettings, useSalesCompare } from '@/hooks/queries/useSales';

const costSettings = useSalesCostSettings as ReturnType<typeof vi.fn>;
const compare = useSalesCompare as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  costSettings.mockReturnValue({ data: { enabled: true } });
  compare.mockReturnValue({
    data: {
      current: { totalRevenue: 1200 },
      previous: { totalRevenue: 1000 },
      samePeriodLastYear: { totalRevenue: 800 },
      revenueChangePercentage: 20,
      lastYearRevenueChangePercentage: -10,
    },
    isLoading: false,
    isError: false,
  });
});

describe('SalesSummary', () => {
  it('renders the four cards including profit when cost tracking is on', () => {
    render(<SalesSummary summary={{ totalRevenue: 500, totalPaid: 300, totalDue: 200, netProfit: 100 } as any} />);
    expect(screen.getByText('مبيعات الشهر')).toBeInTheDocument();
    expect(screen.getByText('المدفوع')).toBeInTheDocument();
    expect(screen.getByText('ديون الشهر')).toBeInTheDocument();
    expect(screen.getByText('الربح الصافي')).toBeInTheDocument();
  });

  it('hides the profit card when cost tracking is disabled', () => {
    costSettings.mockReturnValue({ data: { enabled: false } });
    render(<SalesSummary summary={{ totalRevenue: 500 } as any} />);
    expect(screen.queryByText('الربح الصافي')).not.toBeInTheDocument();
  });

  it('falls back to zero values without a summary', () => {
    render(<SalesSummary />);
    expect(screen.getByText('مبيعات الشهر')).toBeInTheDocument();
  });
});

describe('SalesCompareCard', () => {
  it('shows a loading placeholder while fetching', () => {
    compare.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    render(<SalesCompareCard />);
    expect(screen.getByRole('status', { name: 'جارٍ تحميل مقارنة الأداء' })).toBeInTheDocument();
  });

  it('shows the error note on failure', () => {
    compare.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    render(<SalesCompareCard />);
    expect(screen.getByText('تعذر تحميل المقارنة.')).toBeInTheDocument();
  });

  it('renders both comparison rows with up and down arrows', () => {
    render(<SalesCompareCard />);
    expect(screen.getByText('مقارنة الأداء')).toBeInTheDocument();
    expect(screen.getByText('▲ 20.0%')).toBeInTheDocument();
    expect(screen.getByText('▼ 10.0%')).toBeInTheDocument();
  });

  it('shows no-comparison when the percentage is missing', () => {
    compare.mockReturnValue({
      data: { current: { totalRevenue: 100 }, previous: null, samePeriodLastYear: null, revenueChangePercentage: null, lastYearRevenueChangePercentage: null },
      isLoading: false,
      isError: false,
    });
    render(<SalesCompareCard />);
    expect(screen.getAllByText('لا توجد مقارنة')).toHaveLength(2);
  });

  it('switches the period and refetches with it', () => {
    render(<SalesCompareCard />);
    expect(compare).toHaveBeenCalledWith('month');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'week' } });
    expect(compare).toHaveBeenCalledWith('week');
  });
});
