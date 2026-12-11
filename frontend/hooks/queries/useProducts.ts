'use client';

import { useEffect } from 'react';
import { useQuery, useInfiniteQuery, keepPreviousData } from '@tanstack/react-query';
import { useOfflineListSeed } from '@/lib/useOfflineListSeed';
import { useAuthStore, selectUser, selectHasAccessToken } from '@/store/auth.store';
import { productsApi } from '@/api/products.api';
import { queryKeys } from '@/lib/queryKeys';
import { CACHE_TTL } from '@/lib/constants';
import { getPublicListStaleTime } from '@/lib/networkCachePolicy';
import type { ProductsQuery, Product, ProductWithStore } from '@/types/product.types';
import type { PaginationMeta } from '@/types/api.types';
import { getVisitedProduct, saveVisitedProduct } from '@/lib/offlineVisitedProducts';
import {
  getOfflineList,
  saveOfflineList,
  OFFLINE_LIST_KEYS,
  OFFLINE_LIST_LIMITS,
} from '@/lib/offlineListCache';

type ProductsPage = { items: ProductWithStore[]; meta: PaginationMeta };
type MyProductsPage = { items: Product[]; meta: PaginationMeta };

function offlinePage(items: ProductWithStore[]): ProductsPage {
  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: items.length || 1,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: false,
    },
  };
}

/** GET /products — public browse/search. */
export function useProducts(params?: ProductsQuery, options?: { enabled?: boolean }) {
  // FIX PRODUCTS-OFFLINE-CACHE-SCOPE-01: the isBaseBrowse check
  // only listed page/search/categoryId/storeId, but ProductsQuery
  // (types/product.types.ts) also carries city, availability,
  // minPrice, maxPrice, and hasPromotion — any of which changes the
  // result set. A price-filtered, city-filtered, or promotion-only
  // first page (?hasPromotion=true, page 1) was being written into
  // the generic productsBrowse offline slot, so a later unfiltered
  // offline open of /products served that subset back to the user.
  // Same class as ADS-OFFLINE-CACHE-SCOPE-01/-02 and
  // APPT-OFFLINE-CACHE-SCOPE-01. sortBy/sortOrder stay excluded
  // (they reorder the same set, not filter it).
  const isBaseBrowse =
    (!params?.page || params.page === 1) &&
    params?.limit === undefined &&
    !params?.search &&
    !params?.categoryId &&
    !params?.storeId &&
    !params?.city &&
    !params?.availability &&
    params?.minPrice === undefined &&
    params?.maxPrice === undefined &&
    params?.hasPromotion === undefined;
  const queryKey = queryKeys.products.list(params);
  const isHomeSnapshot = params?.limit === 8 && params?.sortBy === 'createdAt' && params?.sortOrder === 'desc'
    && !params?.page && !params?.search && !params?.categoryId && !params?.storeId
    && !params?.city && !params?.availability && params?.minPrice === undefined
    && params?.maxPrice === undefined && params?.hasPromotion === undefined && params?.status === undefined;
  useOfflineListSeed<ProductWithStore, ProductsPage>({
    queryKey,
    cacheKey: OFFLINE_LIST_KEYS.homeProducts,
    enabled: isHomeSnapshot && (options?.enabled ?? true),
    mapItems: offlinePage,
  });
  useOfflineListSeed<ProductWithStore, ProductsPage>({
    queryKey,
    cacheKey: OFFLINE_LIST_KEYS.productsBrowse,
    enabled: isBaseBrowse && (options?.enabled ?? true),
    mapItems: offlinePage,
  });

  return useQuery<ProductsPage>({
    queryKey,
    queryFn: async ({ signal }): Promise<ProductsPage> => {
      try {
        const data = (await productsApi.getAll(params, { signal }).then((r) => r.data.data)) as ProductsPage;
        if (isBaseBrowse && Array.isArray(data?.items)) {
          saveOfflineList(
            OFFLINE_LIST_KEYS.productsBrowse,
            data.items,
            OFFLINE_LIST_LIMITS.productsBrowse,
          );
        }
        return data;
      } catch (err) {
        if (signal.aborted || (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'ERR_CANCELED')) throw err;
        if (isBaseBrowse) {
          const local = getOfflineList<ProductWithStore>(OFFLINE_LIST_KEYS.productsBrowse);
          if (local) return offlinePage(local.items);
        }
        throw err;
      }
    },
    staleTime: getPublicListStaleTime(CACHE_TTL.adsList),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}

/** GET /products/:id — public detail. */
export function useProduct(id: string) {
  const query = useQuery({
    queryKey: queryKeys.products.detail(id),
    queryFn: async ({ signal }) => {
      try {
        const product = (await productsApi.getById(id, { signal })).data.data;
        if (product?.id === id) saveVisitedProduct(product);
        return product;
      } catch (error) {
        if (signal.aborted || (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ERR_CANCELED')) throw error;
        // A real 404 means the product is gone; do not resurrect it from an offline snapshot.
        const status = typeof error === 'object' && error !== null && 'response' in error
          ? (error as { response?: { status?: number } }).response?.status
          : undefined;
        if (status === 404) throw error;
        const cached = getVisitedProduct(id);
        if (cached) return cached;
        throw error;
      }
    },
    staleTime: CACHE_TTL.adDetail,
    enabled: Boolean(id),
  });

  // A successful browser fetch is saved in queryFn. SSR-hydrated data skips
  // queryFn, so persist it once after mount. Do not re-save data returned by
  // the offline fallback: that would incorrectly extend the snapshot TTL.
  useEffect(() => {
    if (query.data?.id === id && !query.isFetchedAfterMount) {
      saveVisitedProduct(query.data);
    }
  }, [id, query.data, query.isFetchedAfterMount]);

  return query;
}

export function useOwnerProduct(id: string) {
  const userId = useAuthStore(selectUser)?.id ?? null;
  const hasToken = useAuthStore(selectHasAccessToken);
  return useQuery({
    queryKey: queryKeys.products.ownerDetail(userId, id),
    enabled: Boolean(id && userId && hasToken),
    queryFn: ({ signal }) => productsApi.getOwnerDetail(id, { signal }).then((r) => {
      if (!r.data.data) throw new Error('Missing owner product payload');
      return r.data.data;
    }),
  });
}

/** GET /products/me — caller's own products (my-store products tab). */
export function useMyProducts(params?: ProductsQuery, options?: { enabled?: boolean }) {
  return useQuery<MyProductsPage>({
    queryKey: queryKeys.products.mine(params),
    queryFn: ({ signal }) => productsApi.getMine(params, { signal }).then((r) => r.data.data as MyProductsPage),
    staleTime: CACHE_TTL.myAds,
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}


/** GET /products/me with cursor-like page progression for large owner lists. */
export function useInfiniteMyProducts(params: Omit<ProductsQuery, 'page'>, options?: { enabled?: boolean }) {
  return useInfiniteQuery<MyProductsPage>({
    queryKey: queryKeys.products.mineInfinite(params),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => productsApi.getMine({ ...params, page: Number(pageParam) }, { signal }).then((r) => r.data.data as MyProductsPage),
    getNextPageParam: (lastPage) => lastPage.meta.hasNextPage ? (lastPage.meta.page ?? 1) + 1 : undefined,
    staleTime: CACHE_TTL.myAds,
    enabled: options?.enabled ?? true,
  });
}
