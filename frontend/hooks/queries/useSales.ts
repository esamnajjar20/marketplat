'use client';
import { queryOptions, useQuery, useInfiniteQuery, keepPreviousData } from '@tanstack/react-query';
import { salesApi } from '@/api/sales.api';
import { queryKeys, type SalesListQueryParams } from '@/lib/queryKeys';
import type { SalesPage } from '@/types/sale.types';
import { CACHE_TTL } from '@/lib/constants';

/** Shared typed options keep the request parameters tied to the cache identity. */
export function salesListQueryOptions(params?: SalesListQueryParams) {
  return queryOptions<SalesPage, Error, SalesPage, ReturnType<typeof queryKeys.sales.list>>({
    queryKey: queryKeys.sales.list(params),
    // Keep the request tied to the same params used to build this key.
    // Avoid positional queryKey[2] access: a key layout change should not
    // silently send a different request than the cache identity describes.
    queryFn: async ({ signal }) => {
      const response = await salesApi.list(params, { signal });
      const data: unknown = response.data.data;
      if (
        !data ||
        typeof data !== 'object' ||
        !Array.isArray((data as { items?: unknown }).items) ||
        !(data as { meta?: unknown }).meta ||
        typeof (data as { meta?: unknown }).meta !== 'object'
      ) {
        throw new Error('Invalid sales list response: expected items and pagination metadata.');
      }
      return data as SalesPage;
    },
    placeholderData: keepPreviousData,
    staleTime: CACHE_TTL.salesList,
  });
}

export function useSales(params?: SalesListQueryParams) {
  return useQuery(salesListQueryOptions(params));
}

export function useSalesSummary(period: 'day' | 'week' | 'month' | 'year' = 'month') {
  return useQuery({
    queryKey: queryKeys.sales.summary(period),
    queryFn: ({ signal }) => salesApi.summary(period, { signal }).then((r) => r.data.data),
    staleTime: CACHE_TTL.salesData,
  });
}

export function useSalesChart(period: 'day' | 'week' | 'month' = 'day', range?: { from?: string; to?: string }) {
  return useQuery({
    queryKey: queryKeys.sales.chart(period, range),
    queryFn: ({ signal }) => salesApi.chart({ period, ...range }, { signal }).then((r) => r.data.data ?? []),
    staleTime: CACHE_TTL.salesData,
  });
}

export function useSalesCompare(period: 'week'|'month'|'year' = 'month') {
  return useQuery({
    queryKey: queryKeys.sales.compare(period),
    queryFn: ({ signal }) => salesApi.compare(period, { signal }).then((r) => r.data.data),
    staleTime: CACHE_TTL.salesData,
  });
}


export function useSalesCostSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.sales.costSettings(),
    queryFn: ({ signal }) => salesApi.costSettings({ signal }).then(r => r.data.data),
    staleTime: CACHE_TTL.salesCostSettings,
    enabled,
  });
}

export function useSalesCostProducts(enabled = true, search = '') {
  return useInfiniteQuery({
    queryKey: queryKeys.sales.costProducts(search),
    initialPageParam: 1,
    queryFn: async ({ signal, pageParam }) => {
      const response = await salesApi.costProducts(
        { page: pageParam, limit: 50, ...(search ? { q: search } : {}) },
        { signal }
      );
      const pagination = response.data.meta?.pagination;
      if (!Array.isArray(response.data.data) || !pagination) {
        throw new Error('Invalid cost-products response: expected rows and pagination metadata.');
      }
      return { items: response.data.data, pagination };
    },
    getNextPageParam: lastPage =>
      lastPage.pagination.hasNextPage ? (lastPage.pagination.page ?? 1) + 1 : undefined,
    enabled,
    staleTime: CACHE_TTL.salesCostProducts,
  });
}

export function useDebtSummary() {
  return useQuery({ queryKey: queryKeys.sales.debtSummary(), queryFn: ({ signal }) => salesApi.debtSummary({ signal }).then(r => r.data.data), staleTime: CACHE_TTL.salesDebtSummary });
}


export function useSalesDashboard() {
  return useQuery({
    queryKey: queryKeys.sales.dashboard(),
    queryFn: ({ signal }) => salesApi.dashboard({ signal, skipServerErrorRetry: true }).then(r => r.data.data),
    // A 500 is a deterministic application failure, not a cold-start signal.
    // Avoid retrying this expensive aggregate automatically; the dashboard
    // exposes a user-triggered retry after the backend issue is corrected.
    retry: false,
    retryOnMount: false,
    staleTime: CACHE_TTL.salesDashboard,
  });
}

export function useSalesReceipt(id: string) {
  return useQuery({
    queryKey: queryKeys.sales.receipt(id),
    queryFn: ({ signal }) => salesApi.receipt(id, { signal }).then((response) => {
      const data = response.data.data;
      if (!data?.sale) throw new Error('Receipt response is empty.');
      return data;
    }),
    enabled: Boolean(id),
    staleTime: CACHE_TTL.salesReceipt,
  });
}

export function useSalesReport(params?: Parameters<typeof salesApi.report>[0]) {
  return useQuery({ queryKey: queryKeys.sales.report(params), queryFn: ({ signal }) => salesApi.report(params, { signal }).then(r => r.data.data), staleTime: CACHE_TTL.salesReport });
}

export function useSalesSmartInsights() {
  return useQuery({ queryKey: queryKeys.sales.smartInsights(), queryFn: ({ signal }) => salesApi.smartInsights({ signal }).then(r => r.data.data), staleTime: CACHE_TTL.salesSmartInsights });
}
