import { normalizeFilterPage } from '../../../../../../shared/filters';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { fetchServerApi } from '@/lib/server/serverApiFetch';
import {
  PublicFollowersList,
  PublicFollowPagination,
} from '@/components/follows/PublicFollowList';
import type { FollowItem } from '@/api/follows.api';
import type { PaginatedResponse } from '@/types/api.types';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}

export const metadata: Metadata = { title: 'المتابعون' };

export default async function FollowersPage({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const page = normalizeFilterPage(query.page);
  const encodedId = encodeURIComponent(id);

  let data: PaginatedResponse<FollowItem>;
  try {
    // Server fetch helper (API_WORKER binding): the browser axios client cannot
    // reach the API worker from SSR, which made this page always show the error state.
    const res = await fetchServerApi<FollowItem[]>(
      `/follows/users/${encodedId}/followers?page=${page}&limit=20`,
      { mode: 'no-store', timeoutMs: 5_000 },
    );
    const pagination = res.meta?.pagination;
    data = {
      items: res.data ?? [],
      meta: pagination ?? { total: 0, page, limit: 20, totalPages: 0, hasNextPage: false, hasPrevPage: false },
    };
  } catch (err) {
    // Only a confirmed 404 means "profile not found"; anything else gets the retry card.
    const status =
      (err as { statusCode?: number })?.statusCode ??
      (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) notFound();
    return (
      <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
        <h1 className="mb-5 text-2xl font-bold">المتابعون</h1>
        <div role="alert" className="rounded-2xl border border-dashed border-border p-8 text-center">
          <p className="text-sm text-muted-foreground">تعذّر تحميل المتابعين.</p>
          <a
            href={`/profile/${encodedId}/followers${page > 1 ? `?page=${page}` : ''}`}
            className="mt-3 inline-flex items-center rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            إعادة المحاولة
          </a>
        </div>
      </div>
    );
  }

  const totalPages = data.meta.totalPages ?? 0;
  if (totalPages > 0 && page > totalPages) {
    redirect(`/profile/${encodedId}/followers?page=${totalPages}`);
  }

  const people = data.items
    .map((item) => item.follower)
    .filter((person): person is NonNullable<typeof person> => Boolean(person));

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
      <IntentPrefetchLink
        href={`/profile/${encodedId}`}
        prefetch={false}
        className="mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline"
      >
        العودة إلى الملف الشخصي
      </IntentPrefetchLink>
      <div className="mb-5 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">المتابعون</h1>
          <p className="mt-1 text-sm text-muted-foreground">الأشخاص الذين يتابعون هذا الحساب</p>
        </div>
        {/* Rows whose follower account no longer resolves are dropped from the list,
          so show the visible count when it differs from the API total (it said "1"
          above an empty list). */}
        <span className="text-sm tabular-nums text-muted-foreground">
          {(data.meta.totalPages ?? 1) <= 1 && people.length < (data.meta.total ?? 0) ? people.length : data.meta.total}
        </span>
      </div>
      <PublicFollowersList
        items={people}
        empty="لا يوجد متابعون لهذا الحساب حتى الآن."
      />
      <PublicFollowPagination
        meta={data.meta}
        page={page}
        basePath={`/profile/${encodedId}/followers`}
      />
    </div>
  );
}
