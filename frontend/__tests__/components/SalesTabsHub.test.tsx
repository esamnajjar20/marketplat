/**
 * Unit tests for SalesTabsHub.
 * Place under: frontend/__tests__/components/SalesTabsHub.test.tsx
 * Run: npx vitest run __tests__/components/SalesTabsHub.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { setupUser } from '@/test-support/user-event';

// Resolve dynamic imports eagerly inside the test so tabs render synchronously.
vi.mock('next/dynamic', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: (loader: () => Promise<Record<string, ComponentType<any>>>) => {
      return function DynamicStub(props: any) {
        const [Comp, setComp] = React.useState<ComponentType<any> | null>(null);
        React.useEffect(() => {
          let live = true;
          void loader().then((mod) => { if (live) setComp(() => mod as unknown as ComponentType<any>); });
          return () => { live = false; };
        }, []);
        return Comp ? <Comp {...props} /> : null;
      };
    },
  };
});

vi.mock('next/navigation', () => ({ useSearchParams: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/components/shared/ui/PullToRefresh', () => ({
  PullToRefresh: ({ children }: any) => <div>{children}</div>,
}));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/queries/useSales', () => ({ useSalesCostSettings: vi.fn(), useSalesDashboard: vi.fn(), useSalesChart: vi.fn(), useSalesCompare: vi.fn() }));
vi.mock('@/components/shared/hub/TabsHub', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const { useSearchParams } = await import('next/navigation');
  return {
    TabsHub: ({ tabs, meta, renderTab, defaultTab, resolveTab, onActiveChange }: any) => {
      const search = useSearchParams().toString();
      const initial = resolveTab ? resolveTab(search) : defaultTab;
      const [active, setActive] = React.useState(initial);
      return (
        <div>
          <div role="tablist">
            {tabs.map((tab: string) => (
              <button key={tab} type="button" onClick={() => { setActive(tab); onActiveChange?.(tab); }}>{meta[tab].label}</button>
            ))}
          </div>
          <div data-testid="tab-body">{renderTab(active)}</div>
        </div>
      );
    },
  };
});
vi.mock('@/components/shared/feedback/SuspenseFallback', () => ({ SuspenseFallback: () => null }));

vi.mock('@/components/sales/SalesPageClient', () => ({ SalesPageClient: () => <div data-testid="page-client" /> }));
vi.mock('@/components/sales/SalesDashboard', () => ({ SalesDashboard: () => <div data-testid="dashboard" /> }));
vi.mock('@/components/sales/SalesListClient', () => ({ SalesListClient: () => <div data-testid="list-client" /> }));
vi.mock('@/components/sales/SalesCustomersSection', () => ({ SalesCustomersSection: () => <div data-testid="customers" /> }));
vi.mock('@/components/sales/SalesDebtsSection', () => ({ SalesDebtsSection: () => <div data-testid="debts" /> }));
vi.mock('@/components/sales/SalesInstallmentsSection', () => ({ SalesInstallmentsSection: () => <div data-testid="installments" /> }));
vi.mock('@/components/sales/SalesReports', () => ({ SalesReports: () => <div data-testid="reports" /> }));
vi.mock('@/components/sales/SalesCostSection', () => ({ SalesCostSection: () => <div data-testid="costs" /> }));
vi.mock('@/components/sales/SalesAutomationPanel', () => ({ SalesAutomationPanel: () => <div data-testid="automation" /> }));
vi.mock('@/components/sales/SalesSmartInsights', () => ({ SalesSmartInsights: () => <div data-testid="smart" /> }));
vi.mock('@/components/sales/SalesChart', () => ({ SalesChart: () => <div data-testid="chart" /> }));
vi.mock('@/components/sales/SalesCompareCard', () => ({ SalesCompareCard: () => <div data-testid="compare" /> }));
vi.mock('@/components/sales/SalesAnalyticsExtras', () => ({
  SalesAnalyticsKpis: () => <div data-testid="kpis" />,
  SalesAnalyticsTops: () => <div data-testid="tops" />,
}));
vi.mock('@/components/sales/AddSaleDialog', () => ({
  AddSaleDialog: ({ open }: any) => (open ? <div data-testid="add-sale" /> : null),
}));

import { SalesTabsHub } from '@/components/sales/SalesTabsHub';
import { useSearchParams } from 'next/navigation';
import { useSalesCostSettings, useSalesDashboard, useSalesChart, useSalesCompare } from '@/hooks/queries/useSales';

const searchParams = useSearchParams as ReturnType<typeof vi.fn>;
const costSettings = useSalesCostSettings as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.mockReturnValue(new URLSearchParams());
  costSettings.mockReturnValue({ data: { enabled: true } });
});

describe('SalesTabsHub', () => {
  it('renders the overview tab by default with all nine sections listed', async () => {
    render(<SalesTabsHub />);
    expect(await screen.findByTestId('page-client')).toBeInTheDocument();
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'التكلفة الحقيقية' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'التحليلات الذكية' })).toBeInTheDocument();
  });

  it('starts overview dashboard before lazy panels mount and leaves analytics disabled', () => {
    render(<SalesTabsHub />);
    expect(useSalesCostSettings).toHaveBeenCalledWith(true);
    expect(useSalesDashboard).toHaveBeenCalledWith(true);
    expect(useSalesChart).toHaveBeenCalledWith('day', undefined, false);
    expect(useSalesCompare).toHaveBeenCalledWith('month', false);
  });

  it('starts the three analytics reads without loading cost settings first', () => {
    searchParams.mockReturnValue(new URLSearchParams('tab=analytics'));
    render(<SalesTabsHub />);
    expect(useSalesCostSettings).toHaveBeenCalledWith(false);
    expect(useSalesDashboard).toHaveBeenCalledWith(true);
    expect(useSalesChart).toHaveBeenCalledWith('day', undefined, true);
    expect(useSalesCompare).toHaveBeenCalledWith('month', true);
  });

  it('switches tabs and lazily mounts the matching body', async () => {
    const user = setupUser();
    render(<SalesTabsHub />);
    await user.click(screen.getByRole('button', { name: 'المبيعات' }));
    expect(await screen.findByTestId('list-client')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'الديون' }));
    expect(await screen.findByTestId('debts')).toBeInTheDocument();
  });

  it('hides the costs tab when cost tracking is disabled', () => {
    costSettings.mockReturnValue({ data: { enabled: false } });
    render(<SalesTabsHub />);
    expect(screen.queryByRole('button', { name: 'التكلفة الحقيقية' })).not.toBeInTheDocument();
  });

  it('falls back to the default tab when the URL asks for hidden costs', async () => {
    searchParams.mockReturnValue(new URLSearchParams('tab=costs'));
    costSettings.mockReturnValue({ data: { enabled: false } });
    render(<SalesTabsHub />);
    expect(await screen.findByTestId('page-client')).toBeInTheDocument();
  });

  it('honors a valid tab from the URL', async () => {
    searchParams.mockReturnValue(new URLSearchParams('tab=customers'));
    render(<SalesTabsHub />);
    expect(await screen.findByTestId('customers')).toBeInTheDocument();
  });

  it('mounts the quick-sale dialog only after the first click', async () => {
    const user = setupUser();
    render(<SalesTabsHub />);
    expect(screen.queryByTestId('add-sale')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تسجيل بيع سريع' }));
    expect(await screen.findByTestId('add-sale')).toBeInTheDocument();
  });

  it('fetches cost settings only for tabs that need them', async () => {
    const user = setupUser();
    render(<SalesTabsHub />);
    expect(costSettings).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole('button', { name: 'العملاء' }));
    await screen.findByTestId('customers');
    expect(costSettings).toHaveBeenCalledWith(false);
  });
});
