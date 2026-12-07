'use client';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { ChevronLeft, Home } from 'lucide-react';
import { ROUTES } from '@/lib/constants';
import { useCategoryHref } from '@/components/ads/AdDetail';
import type { Ad } from '@/types/ad.types';

interface Props {
  ad: Ad;
}

/**
 * Design pass (ad detail page): previously the ad detail page dropped
 * the visitor straight into <AdDetail> with zero orientation — no
 * indication of how they got there or how to step back up a level
 * (category → search), just a floating card. This gives the page a
 * sense of place using the same category-slug resolution AdDetail's
 * own category link already relies on (see BUG-05's useCategoryHref),
 * so it's never a second source of truth for that mapping.
 */
export function AdBreadcrumb({ ad }: Props) {
  const categoryHref = useCategoryHref(ad.category?.id);

  return (
    <nav aria-label="مسار التصفح" className="-mt-2 mb-2 sm:mt-0 sm:mb-4 flex items-center gap-1.5 overflow-x-auto overscroll-x-contain text-sm text-muted-foreground">
      <IntentPrefetchLink href={ROUTES.home} className="flex min-h-11 sm:min-h-6 shrink-0 items-center gap-1 hover:text-primary" prefetch={false}>
        <Home className="h-3.5 w-3.5" />
        الرئيسية
      </IntentPrefetchLink>
      {ad.category && categoryHref && (
        <>
          <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
          <IntentPrefetchLink href={categoryHref} className="inline-flex min-h-11 sm:min-h-6 shrink-0 items-center hover:text-primary" prefetch={false}>
            {ad.category.nameAr}
          </IntentPrefetchLink>
        </>
      )}
      <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate text-foreground/80">{ad.title}</span>
    </nav>
  );
}
