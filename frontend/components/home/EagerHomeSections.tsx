'use client';

import { HomeDiscoverHero } from './HomeDiscoverHero';
import { HomeContextStrip } from './HomeContextStrip';
import { FeaturedCarousel } from './FeaturedCarousel';

/**
 * Homepage first-screen order:
 * Hero → city context → featured carousel.
 *
 * The type shortcuts (إعلانات/منتجات/خدمات/متاجر) and the inline search field
 * were removed on purpose: both duplicate the Explore tab / header search icon.
 *
 * PERF-LCP-02: the hero and city strip are static content — they do not read
 * the home feed — so they render immediately, including in the SSR HTML.
 * Previously the whole first screen was gated on `feed.isPending`, which kept
 * the LCP element (the hero heading) off the page until the feed query
 * resolved; on a slow network or a waking backend that meant seconds of
 * skeleton before the largest paint. The carousel keeps its own pending
 * skeleton inside FeaturedCarousel, so only the data-dependent block waits.
 */
export function EagerHomeSections() {
  return (
    <>
      <HomeDiscoverHero />
      <div className="space-y-3 pt-3 sm:space-y-4 sm:pt-4">
        <HomeContextStrip />
      </div>
      <div className="container mx-auto max-w-7xl space-y-4 px-3 pt-3 sm:space-y-5 sm:px-4 sm:pt-4">
        <FeaturedCarousel />
      </div>
    </>
  );
}
