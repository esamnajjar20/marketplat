'use client';
import dynamic from 'next/dynamic';
import { DevErrorBoundary } from '@/components/shared/DevErrorBoundary';
import type { BrowsePage } from '@/types/browse.types';
import type { ServiceListingWithProvider } from '@/types/service.types';
import type { BrowseSearchParams } from '@/lib/browseSearchParams';
import { ServiceListingCardSkeleton } from '@/components/shared/skeletons/ServiceListingCardSkeleton';

const ServicesPageClient = dynamic(
  () => import('./ServicesPageClient').then((m) => ({ default: m.ServicesPageClient })),
  { loading: () => (
      <div className="container mx-auto max-w-7xl space-y-2.5 px-3 py-8" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <ServiceListingCardSkeleton key={i} />
        ))}
      </div>
    ) },
);

interface ServicesPageShellProps {
  initialPage?: BrowsePage<ServiceListingWithProvider> | null;
  initialPageUpdatedAt?: number;
  searchParams?: BrowseSearchParams;
}

export function ServicesPageShell({ initialPage, initialPageUpdatedAt, searchParams }: ServicesPageShellProps = {}) {
  return (
    <DevErrorBoundary label="ServicesPage">
      <ServicesPageClient initialPage={initialPage} initialPageUpdatedAt={initialPageUpdatedAt} searchParams={searchParams} />
    </DevErrorBoundary>
  );
}
