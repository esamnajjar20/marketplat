'use client';

import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Trash2, AlertTriangle, Bookmark, RefreshCw } from 'lucide-react';
import { useSavedSearches } from '@/hooks/queries/useSavedSearches';
import { useDeleteSavedSearch } from '@/hooks/mutations/useSavedSearchMutations';
import { CONDITION_LABELS, ROUTES } from '@/lib/constants';
import { formatDate, formatPrice } from '@/lib/formatters';
import type { SavedSearch, SavedSearchFilters } from '@/types/savedSearch.types';
import { cn } from '@/lib/utils';
import { savedSearchDedupeKey } from '@/lib/savedSearchDedupe';
import { buildFilterParams, buildFilterHref } from '../../../shared/filters';

function searchUrlFor(filters: SavedSearchFilters): string {
  const type = filters.type ?? 'ads';

  if (type === 'products') {
    return buildFilterHref(ROUTES.products, buildFilterParams({
      search: filters.q,
      categoryId: filters.categoryId,
      minPrice: filters.minPrice,
      maxPrice: filters.maxPrice,
    }, { profile: 'productsBrowse' }));
  }

  if (type === 'services') {
    return buildFilterHref(ROUTES.services, buildFilterParams({
      search: filters.q,
      categoryId: filters.categoryId,
      minPrice: filters.minPrice,
      maxPrice: filters.maxPrice,
    }, { profile: 'servicesBrowse' }));
  }

  // type=ads keeps the replayed search scoped to ads: without it /search
  // runs the unified "all" search and silently ignores the saved condition.
  return buildFilterHref(ROUTES.search, buildFilterParams({
    type: 'ads',
    q: filters.q,
    city: filters.city,
    categoryId: filters.categoryId,
    condition: filters.condition,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
  }, { profile: 'globalSearch' }));
}

const TYPE_LABELS: Record<'ads' | 'products' | 'services', string> = {
  ads: 'إعلانات',
  products: 'منتجات',
  services: 'خدمات',
};

const TYPE_CHIP: Record<'ads' | 'products' | 'services', string> = {
  ads: 'bg-primary-soft text-primary',
  products: 'bg-accent-soft text-accent',
  services: 'bg-muted text-muted-foreground',
};

function filterChips(filters: SavedSearchFilters): string[] {
  const chips: string[] = [];
  if (filters.q) chips.push(filters.q);
  if (filters.city) chips.push(filters.city);
  if (filters.condition) chips.push(CONDITION_LABELS[filters.condition] ?? filters.condition);
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    if (filters.maxPrice !== undefined && filters.minPrice === undefined) {
      chips.push(`حتّى ${formatPrice(filters.maxPrice)}`);
    } else if (filters.minPrice !== undefined && filters.maxPrice === undefined) {
      chips.push(`من ${formatPrice(filters.minPrice)}`);
    } else {
      chips.push(`${formatPrice(filters.minPrice!)} – ${formatPrice(filters.maxPrice!)}`);
    }
  }
  return chips;
}

function SavedSearchRow({ search }: { search: SavedSearch }) {
  const deleteSavedSearch = useDeleteSavedSearch();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const type = search.filters.type ?? 'ads';
  // VISUAL-BATCH2-05: the query chip duplicated the card title word-for-word
  // when the label was the query text. Drop that chip; the remaining filter
  // chips (city, condition, price) are what tell same-title entries apart.
  const chips = filterChips(search.filters).filter((chip) => chip !== search.label);
  // Delete buttons need unique accessible names even when two searches share
  // a title — append the distinguishing filters.
  const deleteLabel = `حذف البحث المحفوظ ${search.label}${chips.length > 0 ? ` (${chips.join('، ')})` : ''}`;

  return (
    <article className="rounded-card border border-border bg-card p-3.5 shadow-xs">
      <div className="flex items-start gap-2">
        <button
          type="button"
          aria-label={deleteLabel}
          disabled={deleteSavedSearch.isPending}
          onClick={() => setConfirmOpen(true)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-border bg-card text-muted-foreground hover:bg-destructive-soft hover:text-destructive disabled:opacity-50"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <span className={cn('inline-flex h-[22px] items-center rounded-full px-2 text-2xs-tight font-bold', TYPE_CHIP[type])}>
              {TYPE_LABELS[type]}
            </span>
          </div>
          <h3 className="mt-1 break-words text-card-title font-extrabold text-foreground" dir="auto">{search.label}</h3>
          {chips.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Array.from(new Set(chips)).map((chip) => (
                <bdi
                  key={chip}
                  className="min-h-6 min-w-0 max-w-full break-words rounded-xl bg-muted px-2.5 py-1 text-xs font-bold text-muted-foreground"
                >
                  {chip}
                </bdi>
              ))}
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            أُنشئ في {formatDate(search.createdAt)}
            {search.lastNotifiedAt ? ` · آخر تنبيه ${formatDate(search.lastNotifiedAt)}` : ''}
          </p>
        </div>
      </div>
      <IntentPrefetchLink
        href={searchUrlFor(search.filters)}
        className="mt-3 flex h-11 w-full items-center justify-center rounded-[10px] border border-primary/25 bg-card text-sm-tight font-bold text-primary transition-colors hover:bg-primary-soft" prefetch={false}
      >
        عرض النتائج المطابقة
      </IntentPrefetchLink>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="حذف البحث المحفوظ؟"
        description={`سيتم حذف "${search.label}" نهائيًا.`}
        confirmLabel="حذف"
        destructive
        isPending={deleteSavedSearch.isPending}
        onConfirm={() => deleteSavedSearch.mutate(search.id, { onSettled: () => setConfirmOpen(false) })}
      />
    </article>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="جارٍ التحميل">
      {Array.from({ length: 2 }).map((_, i) => (
        <div key={i} className="rounded-card border border-border bg-card p-3.5">
          <div className="flex gap-3">
            <div className="h-11 w-11 loading-pulse rounded-[10px] bg-border" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="ms-auto h-5 w-16 loading-pulse rounded-full bg-muted" />
              <div className="h-4 w-2/5 loading-pulse rounded bg-border" />
              <div className="flex gap-1.5">
                <div className="h-6 w-16 loading-pulse rounded-full bg-muted" />
                <div className="h-6 w-20 loading-pulse rounded-full bg-muted" />
              </div>
              <div className="h-3 w-1/3 loading-pulse rounded bg-muted" />
            </div>
          </div>
          <div className="mt-3 h-11 w-full loading-pulse rounded-[10px] bg-muted" />
        </div>
      ))}
    </div>
  );
}

export function SavedSearchesList() {
  const { data: searches, isLoading, isError, refetch } = useSavedSearches();

  // VISUAL-BATCH7-05: collapse exact twins (same label + same filters) —
  // double saves used to render as indistinguishable duplicate cards with
  // identical delete labels.
  const seen = new Set<string>();
  const uniqueSearches = (searches ?? []).filter((search) => {
    const key = savedSearchDedupeKey(search.label, search.filters as Record<string, unknown>);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return (
    <div className="space-y-4">
      {isLoading && <ListSkeleton />}

      {isError && (
        <div className="rounded-card border border-destructive/30 bg-card px-4 py-4 text-center">
          <p className="flex items-center justify-center gap-2 text-sm font-bold text-destructive">
            <AlertTriangle className="h-4 w-4" />
            حدث خطأ أثناء تحميل عمليات البحث المحفوظة
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="mt-3 inline-flex h-11 items-center gap-1.5 rounded-full border border-primary/25 bg-card px-3 text-sm-tight font-bold text-primary"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            إعادة المحاولة
          </button>
        </div>
      )}

      {!isLoading && !isError && (searches ?? []).length === 0 && (
        <div className="rounded-card border border-border bg-card px-4 py-8 text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Bookmark className="h-5 w-5" />
          </span>
          <h2 className="mt-3 text-[16px] font-extrabold text-foreground">لا توجد عمليات بحث محفوظة</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm-tight leading-5 text-muted-foreground">
            احفظ بحثًا من صفحة النتائج وسنُعلمك عند نشر إعلان أو منتج أو خدمة مطابقة
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <IntentPrefetchLink
              prefetch={false}
              href={ROUTES.search}
              className="flex h-11 items-center justify-center rounded-[10px] border border-primary/25 bg-card text-sm-tight font-bold text-primary"
            >
              تصفح الإعلانات
            </IntentPrefetchLink>
            <IntentPrefetchLink
              href={ROUTES.products}
              className="flex h-11 items-center justify-center rounded-[10px] border border-primary/25 bg-card text-sm-tight font-bold text-primary" prefetch={false}
            >
              تصفح المنتجات
            </IntentPrefetchLink>
            <IntentPrefetchLink
              href={ROUTES.services}
              className="flex h-11 items-center justify-center rounded-[10px] border border-primary/25 bg-card text-sm-tight font-bold text-primary" prefetch={false}
            >
              تصفح الخدمات
            </IntentPrefetchLink>
          </div>
        </div>
      )}

      {!isLoading && !isError && uniqueSearches.length > 0 && (
        <div className="space-y-3">
          {uniqueSearches.map((search) => (
            <SavedSearchRow key={search.id} search={search} />
          ))}
        </div>
      )}
    </div>
  );
}
