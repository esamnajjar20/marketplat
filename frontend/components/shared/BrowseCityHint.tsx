'use client';

import { MapPin } from 'lucide-react';
import { useBrowseCity } from '@/hooks/useBrowseCity';
import { cn } from '@/lib/utils';

/**
 * Shows the active browse city on list/search results so filters feel grounded.
 * UI-
 *
 * `activeCity` is the city the visible results are ACTUALLY filtered by
 * (the URL ?city= param). Callers whose list ignores the browse-city
 * preference pass it explicitly: the hint claims "النتائج في <city>" and
 * must never describe an unfiltered list, nor name the profile city while
 * the results are filtered by a different one (BUGFIX: ProductsGrid used
 * to show "النتائج في <profile city> · من ملفك" over an unfiltered grid).
 */
export function BrowseCityHint({ className, activeCity }: { className?: string; activeCity?: string }) {
  const { city: browseCity, isReady, source } = useBrowseCity();
  const city = activeCity ?? browseCity;
  if (!isReady || !city) return null;

  return (
    <p
      className={cn(
        'flex items-center gap-1.5 text-xs text-muted-foreground',
        className,
      )}
    >
      <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
      <span>
        النتائج في <span className="font-semibold text-foreground">{city}</span>
        {activeCity === undefined && source === 'profile' ? <span className="text-muted-foreground"> · من ملفك</span> : null}
      </span>
    </p>
  );
}
