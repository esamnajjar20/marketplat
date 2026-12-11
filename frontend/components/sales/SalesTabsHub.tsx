'use client';

import dynamic from 'next/dynamic';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, Brain, ClipboardList, LayoutDashboard, Plus, ReceiptText, Users, WalletCards, FileSpreadsheet } from 'lucide-react';
import { PullToRefresh } from '@/components/shared/ui/PullToRefresh';
import { queryKeys } from '@/lib/queryKeys';
import { invalidateCustomerCaches } from '@/lib/queryInvalidation';
import { TabsHub } from '@/components/shared/hub/TabsHub';
import { Button } from '@/components/shared/ui/Button';
import { useSalesChart, useSalesCompare, useSalesCostSettings, useSalesDashboard } from '@/hooks/queries/useSales';
import {
  DEFAULT_SALES_HUB_TAB,
  SALES_HUB_PATH,
  SALES_HUB_TABS,
  resolveSalesHubTab,
  searchForSalesHubTabSwitch,
  type SalesHubTab,
} from '@/lib/salesHubTabs';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';

const SalesPageClient = dynamic(() =>
  import('./SalesPageClient').then((module) => module.SalesPageClient),
);
const SalesListClient = dynamic(() =>
  import('./SalesListClient').then((module) => module.SalesListClient),
);
const SalesCustomersSection = dynamic(() =>
  import('./SalesCustomersSection').then((module) => module.SalesCustomersSection),
);
const SalesDebtsSection = dynamic(() =>
  import('./SalesDebtsSection').then((module) => module.SalesDebtsSection),
);
const SalesInstallmentsSection = dynamic(() =>
  import('./SalesInstallmentsSection').then((module) => module.SalesInstallmentsSection),
);
const SalesChart = dynamic(() =>
  import('./SalesChart').then((module) => module.SalesChart),
);
const SalesDashboard = dynamic(() =>
  import('./SalesDashboard').then((module) => module.SalesDashboard),
);
const SalesReports = dynamic(() =>
  import('./SalesReports').then((module) => module.SalesReports),
);
const AddSaleDialog = dynamic(() =>
  import('./AddSaleDialog').then((module) => module.AddSaleDialog),
);
const SalesAnalyticsKpis = dynamic(() =>
  import('./SalesAnalyticsExtras').then((module) => module.SalesAnalyticsKpis),
);
const SalesAnalyticsTops = dynamic(() =>
  import('./SalesAnalyticsExtras').then((module) => module.SalesAnalyticsTops),
);
const SalesCompareCard = dynamic(() =>
  import('./SalesCompareCard').then((module) => module.SalesCompareCard),
);
const SalesCostSection = dynamic(() =>
  import('./SalesCostSection').then((module) => module.SalesCostSection),
);
const SalesSmartInsights = dynamic(() =>
  import('./SalesSmartInsights').then((module) => module.SalesSmartInsights),
);
const SalesAutomationPanel = dynamic(() =>
  import('./SalesAutomationPanel').then((module) => module.SalesAutomationPanel),
);

const TAB_META: Record<SalesHubTab, { label: string; Icon: typeof WalletCards }> = {
  overview: { label: 'نظرة عامة', Icon: LayoutDashboard },
  sales: { label: 'المبيعات', Icon: ReceiptText },
  customers: { label: 'العملاء', Icon: Users },
  debts: { label: 'الديون', Icon: WalletCards },
  installments: { label: 'الأقساط', Icon: ClipboardList },
  analytics: { label: 'الإحصائيات', Icon: BarChart3 },
  reports: { label: 'التقارير', Icon: FileSpreadsheet },
  costs: { label: 'التكلفة الحقيقية', Icon: WalletCards },
  smart: { label: 'التحليلات الذكية', Icon: Brain },
};

function TabBody({ tab }: { tab: SalesHubTab }) {
  switch (tab) {
    case 'sales':
      return <Suspense fallback={<SuspenseFallback />}><SalesListClient /></Suspense>;
    case 'customers':
      return <Suspense fallback={<SuspenseFallback />}><SalesCustomersSection /></Suspense>;
    case 'debts':
      return <Suspense fallback={<SuspenseFallback />}><SalesDebtsSection /></Suspense>;
    case 'installments':
      return <Suspense fallback={<SuspenseFallback />}><SalesInstallmentsSection /></Suspense>;
    case 'reports':
      return <Suspense fallback={<SuspenseFallback />}><SalesReports /></Suspense>;
    case 'costs':
      return <Suspense fallback={<SuspenseFallback />}><SalesCostSection /></Suspense>;
    case 'smart':
      return <div className="space-y-4"><SalesAutomationPanel /><SalesSmartInsights /></div>;
    case 'analytics':
      return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="text-xl font-extrabold">إحصائيات المبيعات</h2><p className="text-sm text-muted-foreground">تابع الأداء والمقارنة بين الفترات.</p></div>
            <Button size="sm" asChild><IntentPrefetchLink href={`${SALES_HUB_PATH}?tab=sales`} prefetch={false}>سجل المبيعات</IntentPrefetchLink></Button>
          </div>
          <SalesAnalyticsKpis />
          <div className="grid gap-4 lg:grid-cols-[1.7fr_1fr] [&>*]:min-w-0"><SalesChart /><SalesCompareCard /></div>
          <SalesAnalyticsTops />
        </div>
      );
    case 'overview':
    default:
      return <Suspense fallback={<SuspenseFallback />}><SalesPageClient /><SalesDashboard /></Suspense>;
  }
}

export function SalesTabsHub() {
  const searchParams = useSearchParams();
  const urlTab = resolveSalesHubTab(searchParams.toString()) ?? DEFAULT_SALES_HUB_TAB;
  const [activeTab, setActiveTab] = useState<SalesHubTab>(urlTab);
  useEffect(() => setActiveTab(urlTab), [urlTab]);
  const handleActiveChange = useCallback((tab: SalesHubTab) => setActiveTab(tab), []);
  // Cost settings are consumed only by overview, sales cards, and the costs tab.
  // Do not fetch them while the user is viewing customers/debts/installments/reports/analytics/smart.
  const needsCostSettings = activeTab === 'overview' || activeTab === 'sales' || activeTab === 'costs';
  const costSettings = useSalesCostSettings(needsCostSettings);
  const needsAnalytics = activeTab === 'analytics';
  // Start requests together as soon as the protected route mounts, without
  // waiting for the lazy panel chunks. Each panel subscribes to the same key.
  useSalesDashboard(activeTab === 'overview' || needsAnalytics);
  useSalesChart('day', undefined, needsAnalytics);
  useSalesCompare('month', needsAnalytics);
  const visibleTabs = costSettings.data?.enabled === false ? SALES_HUB_TABS.filter((tab) => tab !== 'costs') : SALES_HUB_TABS;
  const resolveTab = (value: string | null | undefined): SalesHubTab => {
    const tab = resolveSalesHubTab(value ?? '') ?? DEFAULT_SALES_HUB_TAB;
    return tab === 'costs' && costSettings.data?.enabled === false ? DEFAULT_SALES_HUB_TAB : tab;
  };
  const queryClient = useQueryClient();
  const [saleOpen, setSaleOpen] = useState(false);
  // Mount the dialog on first use only; it stays mounted afterwards so closing animates.
  const [saleMounted, setSaleMounted] = useState(false);
  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.sales.all() }),
      invalidateCustomerCaches(queryClient),
    ]);
  }, [queryClient]);
  return (
    <PullToRefresh onRefresh={refresh}>
      {/* Reserve scroll space so the quick-sale button cannot cover the last row. */}
      <div className="pb-16">
        <TabsHub<SalesHubTab>
          idPrefix="sales"
          sectionLabel="لوحة المبيعات"
          tabListLabel="أقسام لوحة المبيعات"
          hubPath={SALES_HUB_PATH}
          tabs={visibleTabs}
          defaultTab={DEFAULT_SALES_HUB_TAB}
          meta={TAB_META}
          resolveTab={resolveTab}
          searchForTabSwitch={searchForSalesHubTabSwitch}
          renderTab={(tab) => <TabBody tab={tab} />}
          onActiveChange={handleActiveChange}
        />
      </div>
      {/* بيع سريع: متاح من كل تبويبات مبيعاتي. يرتفع فوق الشريط السفلي في الجوال. */}
      <button
        type="button"
        onClick={() => { setSaleMounted(true); setSaleOpen(true); }}
        className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] end-4 z-30 inline-flex h-12 items-center gap-2 rounded-full bg-primary px-4 text-sm font-extrabold text-primary-foreground shadow-lg transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:bottom-6"
        aria-label="تسجيل بيع سريع"
      >
        <Plus className="h-5 w-5" aria-hidden="true" />
        بيع سريع
      </button>
      {saleMounted ? <AddSaleDialog open={saleOpen} onOpenChange={setSaleOpen} /> : null}
    </PullToRefresh>
  );
}
