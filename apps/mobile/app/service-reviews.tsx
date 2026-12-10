import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus } from '@/features/auth/AuthContext';
import { createServiceReview, fetchServiceReviews, type ServiceReview } from '@/features/services/service-management.api';
import { fetchServiceRequests, type ServiceRequest } from '@/features/services/services.api';
import { reviewCountLabel, summarizeReviewScores } from '@/features/services/review-summary';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { Avatar, Field, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { RatingStars } from '@/components/ui/RatingStars';
import { PageList } from '@/components/ui/PageList';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { toPaginatedResponse } from '@/lib/pagination';
import { fontSizes, radius, spacing } from '@/theme/tokens';
import { formatSafeDate, formatRelativeTime } from '@/lib/date-format';
import { formatDate } from '@/lib/formatters';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
// Server review errors arrive in English (or under generic codes); show Arabic text for the known cases.
function reviewErrorMessage(e: unknown): string {
  const fallback = 'تعذر إرسال التقييم. تأكد أن الطلب مكتمل وأنه يخصك.';
  if (!(e instanceof Error)) return fallback;
  const code = e instanceof ApiError ? e.code : undefined;
  if (code === 'ALREADY_REVIEWED') return 'تم تقييم هذا الطلب مسبقًا.';
  if (code === 'NOT_YOUR_REQUEST_TO_REVIEW') return 'لا يمكنك تقييم طلب لا يخصك.';
  if (code === 'SERVICE_REQUEST_NOT_FOUND') return 'طلب الخدمة غير موجود. تأكد من رقم الطلب.';
  if (code === 'USER_BLOCKED') return 'لا يمكنك تقييم هذا المقدّم.';
  if (/review a completed service request/i.test(e.message)) return 'لا يمكن تقييم الطلب إلا بعد اكتماله.';
  return e.message || fallback;
}
/** ملخص التقييمات: متوسط + توزيع النجوم الخمس — يُحسب من المراجعات المحمّلة فقط. */
function RatingDistribution({ items }: { items: ServiceReview[] }) {
  const { colors } = useAppTheme();
  const summary = useMemo(() => summarizeReviewScores(items.map((r) => r.score)), [items]);
  if (summary.total === 0) return null;
  return (
    <SectionCard>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
        <View style={{ alignItems: 'center', gap: spacing.xxs }}>
          <Text tone="ink" strong size={28}>{summary.average.toFixed(1)}</Text>
          <RatingStars score={summary.average} size={14} />
          <Text tone="muted" size={11}>{reviewCountLabel(summary.total)}</Text>
        </View>
        <View style={{ flex: 1, gap: spacing.xs }}>
          {summary.counts.map((count, i) => {
            const stars = 5 - i;
            const ratio = summary.total > 0 ? count / summary.total : 0;
            return (
              <View key={stars} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Text tone="muted" size={11} style={{ width: 22, textAlign: 'center' }}>{stars}★</Text>
                <View style={{ flex: 1, height: 6, borderRadius: radius.pill, backgroundColor: colors.surfaceSecondary }}>
                  <View style={{ width: `${Math.round(ratio * 100)}%`, height: 6, borderRadius: radius.pill, backgroundColor: colors.accent }} />
                </View>
                <Text tone="muted" size={11} style={{ width: 18, textAlign: 'center' }}>{count}</Text>
              </View>
            );
          })}
        </View>
      </View>
    </SectionCard>
  );
}

const reviewKey = (item: ServiceReview) => item.id;
const renderReview = ({ item }: { item: ServiceReview }) => (
  <SectionCard>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Avatar uri={item.reviewer?.avatarUrl} name={item.reviewer?.name || item.rater?.name || 'عميل'} size="md" />
      <View style={{ flex: 1, alignItems: 'flex-start', gap: spacing.xxs }}>
        <Text tone="ink" strong>{item.reviewer?.name || item.rater?.name || 'عميل'}</Text>
        <RatingStars score={item.score} size={14} />
      </View>
    </View>
    <Text tone="muted">{item.comment || 'بدون تعليق'}</Text>
    <Text tone="muted" size={11}>{formatDate(item.createdAt, 'date') === '—' ? 'التاريخ غير متاح' : `${formatSafeDate(item.createdAt, 'date')} · ${formatRelativeTime(item.createdAt)}`}</Text>
  </SectionCard>
);
export default function ServiceReviewsScreen() {
  const { colors } = useAppTheme();
  const p = useLocalSearchParams<{
    sellerProfileId?: string | string[];
    requestId?: string | string[];
  }>();
  const sellerProfileId = Array.isArray(p.sellerProfileId) ? p.sellerProfileId[0] : p.sellerProfileId;
  const initialRequestId = Array.isArray(p.requestId) ? p.requestId[0] : p.requestId;
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const submittingRef = useRef(false);
  const [requestId, setRequestId] = useState(initialRequestId || '');
  const [score, setScore] = useState(5);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const list = usePaginatedList<ServiceReview>({
    key: `service-reviews:${sellerProfileId ?? ''}`,
    pageSize: 10,
    enabled: Boolean(sellerProfileId),
    fetchPage: async (page) => toPaginatedResponse(await fetchServiceReviews(sellerProfileId as string, page)),
    getItemKey: (item) => item.id,
    mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل التقييمات.'),
  });
  const { items, loading, loadingMore, hasNextPage, loadMoreError: moreError } = list;
  // منتقي الطلبات: طلباتي المكتملة كعميل (GET /service-requests/me = getMyRequestsAsCustomer).
  const myRequests = useAsyncResource<ServiceRequest[]>(
    async (signal) => (await fetchServiceRequests(accessToken as string, false, 1, 50, signal)).items,
    { key: `my-service-requests:${accessToken ? 'auth' : 'anon'}`, manual: true, tag: 'my-service-requests', mapError: () => 'تعذر تحميل طلباتك المكتملة.' },
  );
  const { data: myRequestsData, loading: myRequestsLoading, error: myRequestsError, reload: loadMyRequests } = myRequests;
  useEffect(() => {
    if (accessToken && !initialRequestId) void loadMyRequests();
  }, [accessToken, initialRequestId, loadMyRequests]);
  // requestId فريد لكل تقييم: أي طلب ظهر في المراجعات المحمّلة قيّمه صاحبه، فلا يعرض للاختيار.
  const pickableRequests = useMemo(() => {
    const reviewedIds = new Set(items.map((r) => r.requestId).filter((v): v is string => Boolean(v)));
    return (myRequestsData ?? []).filter((r) => r.status === 'COMPLETED' && !reviewedIds.has(r.id));
  }, [myRequestsData, items]);
  const submit = async () => {
    if (submittingRef.current) return;
    if (!accessToken) {
      pushOnce('/login');
      return;
    }
    if (!requestId.trim()) {
      setFormError('اختر أو أدخل رقم طلب الخدمة المكتمل الذي تريد تقييمه.');
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    setFormError('');
    setMessage('');
    try {
      await createServiceReview({
        requestId: requestId.trim(), score, comment: comment.trim() || undefined
      }, accessToken, csrfToken);
      // A prefilled request id has no input to retype it into: hide the form instead of keeping a hidden empty field.
      if (initialRequestId) setReviewed(true); else setRequestId('');
      setComment('');
      setScore(5);
      setMessage('تم إرسال التقييم.');
    }
    catch (e) {
      setFormError(reviewErrorMessage(e));
      return;
    }
    finally {
      submittingRef.current = false;
      setBusy(false);
    }
    // The review is already saved: a list refresh failure must not be reported as a failed submit.
    await list.refresh().catch(() => undefined);
  };
  const header = !sellerProfileId ? <Notice>معرّف ملف البائع غير متوفر في الرابط.</Notice> : loading && items.length === 0 ? <Notice tone="muted">جارٍ تحميل التقييمات…</Notice> : list.error && items.length === 0 ? <><Notice>{list.error}</Notice><PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void list.refresh()}/></> : items.length === 0 ? <Notice tone="muted">لا توجد تقييمات منشورة بعد.</Notice> : null;
  const footer = <>{list.error && items.length > 0 ? <Notice>{list.error}</Notice> : null}{!loading && hasNextPage ? <><PrimaryButton label={loadingMore ? 'جارٍ التحميل…' : moreError ? 'إعادة المحاولة' : 'تحميل تقييمات إضافية'} variant="secondary" busy={loadingMore} onPress={() => void list.loadMore()}/>{moreError ? <Notice>{moreError}</Notice> : null}</> : null}{isRestoring && !accessToken ? null : accessToken ? reviewed ? null : <SectionCard><Text tone="ink" strong size={17}>أضف تقييمًا بعد إتمام الخدمة</Text>{initialRequestId ? <Notice tone="muted">تمت تعبئة رقم الطلب المكتمل تلقائيًا من الشاشة السابقة.</Notice> : null}{!initialRequestId ? (myRequestsLoading ? <Text tone="muted" size={12}>جارٍ تحميل طلباتك المكتملة…</Text> : myRequestsError ? <><Field label="رقم طلب الخدمة" value={requestId} onChangeText={setRequestId} placeholder="معرّف الطلب المكتمل"/><Text tone="muted" size={11}>{myRequestsError} يمكنك إدخال الرقم يدويًا.</Text></> : pickableRequests.length === 0 ? <Text tone="muted" size={12}>لا توجد لديك طلبات خدمة مكتملة بانتظار التقييم.</Text> : <View style={{ gap: spacing.xs }}><Text tone="muted" size={12}>اختر الطلب المكتمل الذي تريد تقييمه:</Text>{pickableRequests.map((r) => <Pressable key={r.id} accessibilityRole="radio" accessibilityState={{ selected: requestId === r.id }} onPress={() => setRequestId(r.id)} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, borderWidth: 1, borderRadius: radius.md, borderColor: requestId === r.id ? colors.brand : colors.border, backgroundColor: requestId === r.id ? colors.brandSoft : colors.surface, paddingHorizontal: spacing.md, minHeight: 48 }}><Text tone="ink" strong size={13} style={{ flex: 1 }}>{r.listing?.title || 'طلب خدمة'}</Text><Text tone="muted" size={11}>{r.createdAt ? formatSafeDate(r.createdAt, 'date') : ''}</Text></Pressable>)}</View>) : <Text tone="muted">رقم الطلب: {initialRequestId}</Text>}<View style={{
    flexDirection: 'row', justifyContent: 'center', gap: spacing.md
  }}>{[1, 2, 3, 4, 5].map(n => <Pressable key={n} accessibilityRole="radio" accessibilityLabel={`التقييم ${n} من 5 نجوم`} accessibilityState={{ selected: score === n }} onPress={() => setScore(n)} style={{
    width: 44, height: 44, alignItems: 'center', justifyContent: 'center'
  }}><Text style={{
    fontSize: fontSizes[30], color: n <= score ? colors.accent : colors.mutedSoft
  }}>★</Text></Pressable>)}</View><Field label="التعليق (اختياري)" value={comment} onChangeText={setComment} multiline maxLength={500} placeholder="شارك تجربتك"/><PrimaryButton label="إرسال التقييم" onPress={() => void submit()} busy={busy}/></SectionCard> : <PrimaryButton label="تسجيل الدخول لإضافة تقييم" onPress={() => pushOnce('/login')}/>}{formError ? <Notice>{formError}</Notice> : null}{message ? <Notice tone="success">{message}</Notice> : null}</>;
  return <PageList title="تقييمات مقدم الخدمة" refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />} data={items} keyExtractor={reviewKey} renderItem={renderReview} header={<><RatingDistribution items={items}/>{header}</>} footer={footer}/>;
}
