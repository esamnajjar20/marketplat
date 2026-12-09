import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useEffect, useState } from 'react';
import { showToast } from '@/lib/toast';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { router } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { fetchMyFollowedStores, toggleStoreFollow, type FollowedStoreRow } from '@/features/commerce/commerce.api';
import { AppHeader, Badge, EmptyState, ErrorState, LoadingState, PrimaryButton, SearchBar } from '@/components/ui';
import { AppImage } from '@/components/AppImage';
import { fontSizes, radius, spacing } from '@/theme/tokens';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
export default function FollowedStoresScreen() {
  const { colors } = useAppTheme();

  const { user } = useAuthUser();
  const { csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  // يظهر خطأ الإجراء في رأس القائمة؛ يُعرض كتوست أيضًا لمن ضغط زرًا في بطاقة بعيدة.
  useEffect(() => { if (actionError) showToast('تعذّر إلغاء المتابعة', actionError, 'error'); }, [actionError]);
  const {
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    loadMoreError,
    hasNextPage,
    refresh,
    loadMore,
    updateItems,
  } = usePaginatedList<FollowedStoreRow>({
    key: user?.id ?? 'guest',
    enabled: !isRestoring && Boolean(user),
    pageSize: 30,
    fetchPage: async (page, signal) => {
      const token = getAccessToken();
      if (!token) throw new Error('انتهت جلسة الدخول. سجّل الدخول مجددًا.');
      const result = await fetchMyFollowedStores(token, page, 30, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages } };
    },
    getItemKey: (item) => item.store.id,
  });

  const unfollow = async (row: FollowedStoreRow) => {
    const token = getAccessToken();
    if (!token || busyId) return;
    setBusyId(row.store.id);
    setActionError('');
    try {
      await toggleStoreFollow(row.store.id, token, csrfToken);
      updateItems((current) => current.filter((item) => item.store.id !== row.store.id));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'تعذر إلغاء متابعة المتجر.');
    } finally {
      setBusyId(null);
    }
  };

  const visible = items.filter((item) =>
    `${item.store.name} ${item.store.city || ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  return (
    <ScreenFrame>
      <AppHeader title="المتاجر التي أتابعها" />
      {isRestoring ? (
        <LoadingState message="جارٍ استعادة الجلسة…" />
      ) : !user ? (
        <EmptyState title="سجّل الدخول لعرض متابعاتك" actionLabel="تسجيل الدخول" onAction={() => pushOnce('/login')} />
      ) : loading && items.length === 0 ? (
        <LoadingState message="جاري تحميل المتاجر…" />
      ) : error && items.length === 0 ? (
        <ErrorState title="تعذر تحميل المتاجر" description={error} onAction={() => void refresh()} />
      ) : (
        <AppFlashList ItemSeparatorComponent={ListGapMd}
          data={visible}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.x4l }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<BrandRefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListHeaderComponent={(
            <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
              <SearchBar value={query} onChangeText={setQuery} onSubmit={() => undefined} onClear={() => setQuery('')} placeholder="ابحث باسم المتجر أو المدينة…" />
              {error ? <ErrorState title="تعذر تحديث القائمة" description={error} onAction={() => void refresh()} /> : null}
              {actionError ? <ErrorState title="تعذر إلغاء المتابعة" description={actionError} actionLabel="إغلاق" onAction={() => setActionError('')} /> : null}
            </View>
          )}
          ListEmptyComponent={(
            <EmptyState
              title={query ? 'لا توجد متاجر مطابقة' : 'لم تتابع أي متجر بعد'}
              description={query ? (hasNextPage ? 'البحث يشمل المتاجر المحمّلة فقط. اضغط «تحميل المزيد» للبحث في الباقي.' : 'جرّب اسمًا آخر.') : 'اكتشف المتاجر وتابع ما يهمك.'}
              actionLabel="اكتشاف المتاجر"
              onAction={() => router.push('/stores')}
            />
          )}
          renderItem={({ item }) => (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
              <Pressable accessibilityRole="button" onPress={() => router.push(`/stores/${encodeURIComponent(item.store.id)}`)} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                <AppImage variant="list" uri={item.store.logoUrl} style={{ width: 64, height: 64, borderRadius: radius.md }} />
                <View style={{ flex: 1, alignItems: 'flex-start', gap: spacing.xs }}>
                  <Text tone="ink" strong>{item.store.name}</Text>
                  <Text numberOfLines={2} tone="muted">{item.store.description || 'متجر محلي'}</Text>
                  <Text style={{ color: colors.brand, fontSize: fontSizes[12] }}>{item.store.city || 'الموقع غير محدد'}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
                    {item.store.sellerProfile?.verified ? <Badge label="موثّق" tone="success" /> : null}
                    {item.store.isOpen === true ? <Badge label="مفتوح الآن" tone="brand" /> : item.store.isOpen === false ? <Badge label="مغلق الآن" tone="muted" /> : null}
                    {typeof item.store.sellerProfile?.averageRating === 'number' && (item.store.sellerProfile?.totalRatings ?? 0) > 0 ? <Text tone="muted" style={{ fontSize: fontSizes[12] }}>★ {Number(item.store.sellerProfile.averageRating).toFixed(1)} ({item.store.sellerProfile.totalRatings})</Text> : null}
                    {typeof item.store._count?.followers === 'number' ? <Text tone="muted" style={{ fontSize: fontSizes[12] }}>{item.store._count.followers} متابع</Text> : null}
                  </View>
                </View>
              </Pressable>
              <PrimaryButton label={busyId === item.store.id ? '…' : 'إلغاء المتابعة'} variant="secondary" disabled={Boolean(busyId)} busy={busyId === item.store.id} onPress={() => void unfollow(item)} />
            </View>
          )}
          ListFooterComponent={hasNextPage || loadMoreError ? (
            <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
              {loadMoreError ? <ErrorState title="تعذر تحميل المزيد" description={loadMoreError} onAction={() => void loadMore()} /> : null}
              {hasNextPage ? <PrimaryButton label={loadingMore ? 'جارٍ التحميل…' : loadMoreError ? 'إعادة المحاولة' : 'تحميل المزيد'} variant="secondary" busy={loadingMore} onPress={() => void loadMore()} /> : null}
            </View>
          ) : undefined}
        />
      )}
    </ScreenFrame>
  );
}