import { normalizeFilterPage } from '../../../../../../shared/filters';
import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo';
import { notFound, redirect } from 'next/navigation';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { fetchServerApi } from '@/lib/server/serverApiFetch';
import {
  PublicFollowingList,
  PublicFollowPagination,
} from '@/components/follows/PublicFollowList';
import type { FollowItem } from '@/api/follows.api';
import type { PaginatedResponse } from '@/types/api.types';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}

export const metadata: Metadata = buildMetadata({ title: 'أتابعهم', noIndex: true });

export default async function UserFollowingPage({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const page = normalizeFilterPage(query.page);
  const encodedId = encodeURIComponent(id);

  let data: PaginatedResponse<FollowItem>;
  try {
    // Server fetch helper (API_WORKER binding): the browser axios client cannot
    // reach the API worker from SSR, which made this page always show the error state.
    const res = await fetchServerApi<FollowItem[]>(
      `/follows/users/${encodedId}/following?page=${page}&limit=20`,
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
        <h1 className="mb-5 text-2xl font-bold">أتابعهم</h1>
        <div role="alert" className="rounded-2xl border border-dashed border-border p-8 text-center">
          <p className="text-sm text-muted-foreground">تعذّر تحميل قائمة المتابعة.</p>
          <a
            href={`/profile/${encodedId}/following${page > 1 ? `?page=${page}` : ''}`}
            className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted"
          >
            إعادة المحاولة
          </a>
        </div>
      </div>
    );
  }

  const totalPages = data.meta.totalPages ?? 0;
  if (totalPages > 0 && page > totalPages) {
    redirect(`/profile/${encodedId}/following?page=${totalPages}`);
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
      <IntentPrefetchLink
        href={`/profile/${encodedId}`}
        prefetch={false}
        className="mb-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary hover:underline"
      >
        العودة إلى الملف الشخصي
      </IntentPrefetchLink>
      <div className="mb-5 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">أتابعهم</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            المستخدمون والمتاجر والفئات التي يتابعها هذا الحساب
          </p>
        </div>
        <span className="text-sm tabular-nums text-muted-foreground">{data.meta.total}</span>
      </div>
      <PublicFollowingList
        items={data.items}
        empty="هذا الحساب لا يتابع أحدًا حتى الآن."
      />
      <PublicFollowPagination
        meta={data.meta}
        page={page}
        basePath={`/profile/${encodedId}/following`}
      />
    </div>
  );
}
