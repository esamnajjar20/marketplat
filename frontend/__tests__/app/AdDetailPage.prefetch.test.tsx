import { describe, expect, it, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import type { DehydratedState, QueryClient } from '@tanstack/react-query';
import AdDetailPage from '@/app/(public)/ads/[id]/page';
import { queryKeys } from '@/lib/queryKeys';

const { fetchServerApi, prefetchAdDetail } = vi.hoisted(() => ({ fetchServerApi: vi.fn(), prefetchAdDetail: vi.fn() }));
vi.mock('@/lib/server/serverApiFetch', () => ({ fetchServerApi, ServerApiHttpError: class extends Error {} }));
vi.mock('@/lib/prefetch', () => ({ prefetchAdDetail }));
vi.mock('@/lib/structuredData', () => ({ buildAdJsonLd: () => ({}), safeJsonLd: () => '{}' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/components/ads/AdDetailSection', () => ({ AdDetailSection: () => null }));
vi.mock('@/components/ads/PublishedSuccessBanner', () => ({ PublishedSuccessBanner: () => null }));

describe('ad detail secondary prefetches', () => {
  it('starts related first and hands pending secondary queries to hydration without blocking the page', async () => {
    let finish!: (value: { data: [] }) => void;
    const related = new Promise<{ data: [] }>((resolve) => { finish = resolve; });
    fetchServerApi.mockReturnValue(related);
    prefetchAdDetail.mockImplementation(async (qc: QueryClient, id: string) => {
      expect(fetchServerApi).toHaveBeenCalledExactlyOnceWith(`/ads/${id}/related`, expect.any(Object));
      qc.setQueryData(queryKeys.ads.detail(id), { sellerProfileId: 'seller-1' });
    });

    const page = await AdDetailPage({ params: Promise.resolve({ id: 'ad-1' }) });
    expect(fetchServerApi).toHaveBeenLastCalledWith('/sellers/seller-1?includeAds=false', expect.any(Object));
    const boundary = Children.toArray(page.props.children).find((child) => isValidElement<{ state?: DehydratedState }>(child) && child.props.state) as ReactElement<{ state: DehydratedState }>;
    const pending = boundary.props.state.queries.filter((query) => query.state.status === 'pending');
    expect(pending.map((query) => query.queryKey)).toEqual([queryKeys.ads.related('ad-1'), queryKeys.sellers.summary('seller-1')]);
    finish({ data: [] });
    await Promise.all(pending.map((query) => query.promise));
  });
});
