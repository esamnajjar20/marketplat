import { secureRandomToken } from '@/lib/operation-id';
import { usePullRefresh } from '@/hooks/usePullRefresh';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { showToast } from '@/lib/toast';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { SavedCard } from '@/components/favorites/SavedCard';
import {
  FAVORITE_TABS,
  favoriteDiscovery,
  favoriteGridColumns,
  favoriteItemKey as itemKey,
  favoriteItemTab,
  isAdRecord,
  type FavoriteListItem,
  type FavoriteTab,
} from '@/components/favorites/favorite-view';
import { pickRemoteImageUri } from '@/lib/list-image';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useNetInfo } from '@react-native-community/netinfo';
import { ApiError } from '@/api/client';
import {
  useAuthActions,
  useAuthSession,
  useAuthStatus,
  useAuthUser,
} from '@/features/auth/AuthContext';
import {
  fetchFavoriteAdsPage,
  fetchFavoriteEntityPage,
  setFavoriteAdState,
  setFavoriteEntityState,
  type FavoriteEntityRecord,
  type FavoriteRecord,
} from '@/features/ads/favorites.api';
import {
  enqueueFavoriteState,
  listPendingFavoriteStates,
  readFavoriteAdIds,
  writeFavoriteAdIds,
} from '@/features/ads/favorites.store';
import {
  AppHeader,
  EmptyState,
  ErrorState,
  FilterTabs,
  LoadingState,
  Notice,
  PrimaryButton,
  SectionHeader,
  SkeletonList,
} from '@/components/ui';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { spacing, typography, sizes } from '@/theme/tokens';
import { COPY } from '@/lib/copy';
import { favoritesCountLabel } from '@/lib/favorites-count-label';

function entityPrice(
  type: Exclude<FavoriteTab, 'ads'>,
  item: FavoriteEntityRecord['entity'],
): string | undefined {
  if (type === 'stores') return undefined;
  if (type === 'services' && item.pricingType === 'NEGOTIABLE') return 'السعر عند الاتفاق';
  const value = item.effectivePrice?.price ?? item.effectivePrice?.amount ?? item.price;
  if (value == null || value === '') return undefined;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return undefined;
  const formatted = formatMoney(amount);
  return type === 'services' && item.pricingType === 'STARTING_FROM'
    ? `ابتداءً من ${formatted}`
    : formatted;
}

function entityTitle(
  type: Exclude<FavoriteTab, 'ads'>,
  entity: FavoriteEntityRecord['entity'],
): string {
  if (type === 'products' || type === 'stores')
    return entity.name?.trim() || (type === 'products' ? 'منتج محفوظ' : 'متجر محفوظ');
  return entity.title?.trim() || 'خدمة محفوظة';
}

function entityImage(
  type: Exclude<FavoriteTab, 'ads'>,
  entity: FavoriteEntityRecord['entity'],
): string | null {
  if (type === 'stores') return entity.logoUrl || entity.coverImageUrl || null;
  return pickRemoteImageUri(entity.images) ?? null;
}

function entityMeta(
  type: Exclude<FavoriteTab, 'ads'>,
  entity: FavoriteEntityRecord['entity'],
): string {
  const parts =
    type === 'services'
      ? [
          entity.category?.nameAr || entity.category?.name,
          entity.provider?.businessName || entity.provider?.sellerProfile?.displayName,
          entity.city || entity.provider?.city,
        ]
      : [entity.category?.nameAr || entity.category?.name, entity.city || entity.store?.city];
  return parts.filter((part): part is string => Boolean(part?.trim())).join(' · ');
}

function openEntity(type: Exclude<FavoriteTab, 'ads'>, id: string) {
  if (type === 'products') pushOnce({ pathname: '/products/[id]', params: { id } });
  else if (type === 'stores') pushOnce({ pathname: '/stores/[id]', params: { id } });
  else pushOnce({ pathname: '/services/[id]', params: { id } });
}

const FAVORITES_PAGE_SIZE = 20;

/** Refresh page one without discarding pages already loaded (same idea as mergeRefreshedAdsPage in my-ads). */
function mergeRefreshedFavorites(
  existing: FavoriteListItem[],
  fresh: FavoriteListItem[],
  totalPages: number,
): FavoriteListItem[] {
  const freshKeys = new Set(fresh.map(itemKey));
  const merged = [...fresh, ...existing.filter((item) => !freshKeys.has(itemKey(item)))];
  return merged.slice(0, Math.max(fresh.length, Math.max(0, totalPages) * FAVORITES_PAGE_SIZE));
}

function priceLabel(value: number | string | null | undefined): string {
  if (value == null || value === '') return 'السعر عند التواصل';
  const n = Number(value);
  return Number.isFinite(n) ? formatMoney(n) : String(value);
}

export default function FavoritesScreen() {
  const { user } = useAuthUser();
  const { isRestoring } = useAuthStatus();
  if (!isRestoring && user?.id) return <SavedFavorites key={user.id} userId={user.id} />;
  return (
    <ScreenFrame>
      <AppHeader title="المفضلة" />
      <View style={baseStyles.center}>
        {isRestoring ? (
          <LoadingState message="جارٍ استعادة الجلسة…" />
        ) : (
          <EmptyState
            icon="favorite"
            title="سجّل الدخول لعرض مفضلتك"
            description="ستجد هنا الإعلانات والمنتجات والمتاجر والخدمات التي تحفظها في حسابك."
            actionLabel="تسجيل الدخول"
            onAction={() => pushOnce('/login')}
          />
        )}
      </View>
    </ScreenFrame>
  );
}

function SavedFavorites({ userId }: { userId: string }) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const { width, fontScale } = useWindowDimensions();
  const columns = favoriteGridColumns(width, fontScale);
  const { csrfToken } = useAuthSession();
  const { getAccessToken } = useAuthActions();
  const net = useNetInfo();
  const online = net.isConnected === true && net.isInternetReachable !== false;
  const [activeType, setActiveType] = useState<FavoriteTab>('ads');
  const [items, setItems] = useState<FavoriteListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // قفل متزامن: نقرتان في نفس الـtick تسبقان إعادة الرسم بـ busyId.
  const removeBusyRef = useRef(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const hasItemsRef = useRef(false);
  const requestSequence = useRef(0);
  const loadingMoreRef = useRef(false);
  const itemsRef = useRef<FavoriteListItem[]>(items);
  const pageRef = useRef(page);
  // Rows removed locally since the last full page-one load. The server list shifts left by this many rows,
  // so "next page" by page number would skip rows.
  const removedRef = useRef(0);
  itemsRef.current = items;
  pageRef.current = page;

  // Keeps loaded pages (and scroll position) on refresh/focus when the list already has rows.
  const applyFirstPage = useCallback((fresh: FavoriteListItem[], result: { page: number; totalPages: number; total: number }) => {
    removedRef.current = 0;
    if (itemsRef.current.length > 0) {
      const merged = mergeRefreshedFavorites(itemsRef.current, fresh, result.totalPages);
      itemsRef.current = merged;
      hasItemsRef.current = merged.length > 0;
      setItems(merged);
      setPage(Math.max(1, Math.min(pageRef.current, result.totalPages || 1)));
    } else {
      hasItemsRef.current = fresh.length > 0;
      setItems(fresh);
      setPage(result.page);
    }
    setTotalPages(result.totalPages);
    setTotal(result.total);
  }, []);

  const load = useCallback(async (isRefresh = false) => {
    const token = getAccessToken();
    const current = ++requestSequence.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(null);
    if (!token) {
      setItems([]);
      hasItemsRef.current = false;
      setPage(1);
      setTotalPages(1);
      setTotal(0);
      setLoading(false);
      setRefreshing(false);
      setError('سجّل الدخول لعرض المفضلة المتزامنة مع حسابك.');
      return;
    }
    if (isRefresh) setRefreshing(true);
    else if (!hasItemsRef.current) setLoading(true);

    try {
      if (activeType === 'ads') {
        const [recordsResult, pendingResult] = await Promise.allSettled([
          fetchFavoriteAdsPage(token, 1, 20),
          listPendingFavoriteStates(userId),
        ]);
        if (current !== requestSequence.current) return;
        if (recordsResult.status === 'rejected') throw recordsResult.reason;
        const pending = pendingResult.status === 'fulfilled' ? pendingResult.value : [];
        const desiredState = new Map(pending.map((operation) => [operation.adId, operation.favorited]));
        const nextItems = recordsResult.value.items.filter((record) => desiredState.get(record.adId) !== false);
        applyFirstPage(nextItems, recordsResult.value);
      } else {
        const result = await fetchFavoriteEntityPage(activeType === 'products' ? 'product' : activeType === 'stores' ? 'store' : 'service', token, 1, 20);
        if (current !== requestSequence.current) return;
        applyFirstPage(result.items, result);
      }
    } catch (cause) {
      if (current === requestSequence.current) {
        setError(cause instanceof Error ? cause.message : 'تعذر تحميل المفضلة.');
      }
    } finally {
      if (current === requestSequence.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [activeType, applyFirstPage, getAccessToken, userId]);

  const loadMore = useCallback(async () => {
    const token = getAccessToken();
    if (!token || !online || loading || loadingMoreRef.current || loadingMore || page >= totalPages) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    const current = requestSequence.current;
    // After local removals the rows we hold map to server indices 0..items-1, so fetch the page that contains
    // the next missing index (deduped below) instead of page + 1, which would skip `removed` rows.
    const nextPage = removedRef.current > 0
      ? Math.max(1, Math.floor(itemsRef.current.length / FAVORITES_PAGE_SIZE) + 1)
      : page + 1;
    try {
      const result = activeType === 'ads'
        ? await fetchFavoriteAdsPage(token, nextPage, 20)
        : await fetchFavoriteEntityPage(activeType === 'products' ? 'product' : activeType === 'stores' ? 'store' : 'service', token, nextPage, 20);
      if (current !== requestSequence.current) return;

      // Apply the same account-scoped desired-state overlay used by page one.
      // Otherwise an ad removed offline can reappear when its server page loads.
      let pageItems = result.items;
      if (activeType === 'ads') {
        const pending = await listPendingFavoriteStates(userId).catch(() => []);
        if (current !== requestSequence.current) return;
        const desiredState = new Map(pending.map((operation) => [operation.adId, operation.favorited]));
        pageItems = result.items.filter((record) => 'adId' in record ? desiredState.get(record.adId) !== false : true) as typeof result.items;
      }

      setItems((existing) => {
        const existingKeys = new Set(existing.map(itemKey));
        return [...existing, ...pageItems.filter((item) => !existingKeys.has(itemKey(item)))];
      });
      setPage(result.page);
      setTotalPages(result.totalPages);
      setTotal(result.total);
    } catch (cause) {
      if (current === requestSequence.current) setLoadMoreError(cause instanceof Error ? cause.message : 'تعذر تحميل المزيد من المفضلة.');
    } finally {
      if (current === requestSequence.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [activeType, getAccessToken, loading, loadingMore, online, page, totalPages, userId]);

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => { requestSequence.current += 1; };
    }, [load]),
  );

  const onRemoveAd = useCallback((record: FavoriteRecord) => {
    if (!record.adId || busyId || removeBusyRef.current) return;
    removeBusyRef.current = true;
    setBusyId(itemKey(record));
    const screenRequest = requestSequence.current;
    const operationId = `fav-${Date.now()}-${secureRandomToken(8)}`;
    let queued = !online || !getAccessToken();
    const enqueueOffline = () => enqueueFavoriteState({
      userId,
      adId: record.adId,
      favorited: false,
      previousFavorited: true,
      operationId,
    });
    const token = getAccessToken();
    const work = online && token
      ? setFavoriteAdState(record.adId, false, token, operationId, csrfToken).catch((cause) => {
          if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
            queued = true;
            return enqueueOffline();
          }
          throw cause;
        })
      : enqueueOffline();
    void Promise.resolve(work)
      .then(async () => {
        // The server/outbox removal already succeeded; a local id-cache failure must not report it as failed.
        try {
          const ids = await readFavoriteAdIds(userId);
          await writeFavoriteAdIds(ids.filter((id) => id !== record.adId), userId);
        } catch { /* best-effort cache sync */ }
        if (screenRequest === requestSequence.current) {
          removedRef.current += 1;
          setItems((current) => {
            const next = current.filter((item) => itemKey(item) !== itemKey(record));
            hasItemsRef.current = next.length > 0;
            return next;
          });
          setTotal((value) => Math.max(0, value - 1));
        }
        showToast(queued ? 'حُفظت الإزالة للمزامنة' : 'تمت الإزالة من المفضلة', queued ? 'سيُزامن التغيير عند توفر الاتصال والجلسة.' : 'أزيل الإعلان من قائمتك.', queued ? 'info' : 'success');
      })
      .catch((cause) => showToast('تعذر إزالة الإعلان', cause instanceof ApiError || cause instanceof Error ? cause.message : COPY.tryAgain, 'error'))
      .finally(() => { removeBusyRef.current = false; setBusyId(null); });
  }, [busyId, csrfToken, getAccessToken, online, userId]);

  const onRemoveEntity = useCallback(async (record: FavoriteEntityRecord) => {
    if (busyId || !online) {
      if (!online) showToast('الاتصال مطلوب', 'أزل عناصر المنتجات والمتاجر والخدمات من المفضلة عند توفر الاتصال.', 'info');
      return;
    }
    const token = getAccessToken();
    if (!token) { pushOnce('/login'); return; }
    if (removeBusyRef.current) return;
    removeBusyRef.current = true;
    const screenRequest = requestSequence.current;
    setBusyId(itemKey(record));
    try {
      const type = favoriteItemTab(record);
      await setFavoriteEntityState(type, record.entityId, false, token, csrfToken);
      if (screenRequest === requestSequence.current) {
        removedRef.current += 1;
        setItems((current) => {
          const next = current.filter((item) => itemKey(item) !== itemKey(record));
          hasItemsRef.current = next.length > 0;
          return next;
        });
        setTotal((value) => Math.max(0, value - 1));
      }
      showToast('تمت الإزالة من المفضلة', 'أزيل العنصر من قائمتك.', 'success');
    } catch (cause) {
      showToast('تعذر إزالة العنصر', cause instanceof Error ? cause.message : COPY.tryAgain, 'error');
    } finally {
      removeBusyRef.current = false;
      setBusyId(null);
    }
  }, [busyId, csrfToken, getAccessToken, online]);

  const switchTab = useCallback(
    (tab: FavoriteTab) => {
      if (tab === activeType) return;
      requestSequence.current += 1;
      itemsRef.current = [];
      hasItemsRef.current = false;
      removedRef.current = 0;
      setItems([]);
      setLoading(true);
      setError(null);
      setLoadMoreError(null);
      setPage(1);
      setTotalPages(1);
      setTotal(0);
      setActiveType(tab);
    },
    [activeType],
  );

  const renderItem = useCallback(
    ({ item }: { item: FavoriteListItem }) => {
      const removing = busyId === itemKey(item);
      const locked = Boolean(busyId);
      const ad = isAdRecord(item);
      const type = ad ? 'ads' : favoriteItemTab(item);
      const entityType = type === 'ads' ? 'products' : type;
      return (
        <View style={columns === 2 ? baseStyles.gridCell : undefined}>
          {ad ? (
            <SavedCard
              title={item.ad?.title || 'إعلان محفوظ'}
              price={item.ad ? priceLabel(item.ad.price) : undefined}
              meta={[item.ad?.city, item.ad?.category?.nameAr || item.ad?.category?.name]
                .filter(Boolean)
                .join(' · ')}
              imageUri={pickRemoteImageUri(item.ad?.images)}
              icon="megaphone"
                negotiable={Boolean(item.ad?.isNegotiable)}
              removing={removing}
              removalLocked={locked}
              onOpen={() => pushOnce({ pathname: '/ads/[id]', params: { id: item.adId } })}
              onRemove={() => onRemoveAd(item)}
            />
          ) : (
            <SavedCard
              title={entityTitle(entityType, item.entity)}
              meta={entityMeta(entityType, item.entity)}
              price={entityPrice(entityType, item.entity)}
              imageUri={entityImage(entityType, item.entity)}
              icon={
                entityType === 'products'
                  ? 'product'
                  : entityType === 'stores'
                    ? 'store'
                    : 'service'
              }
              isStore={entityType === 'stores'}
              removing={removing}
              removalLocked={locked || !online}
              onOpen={() => openEntity(entityType, item.entityId)}
              onRemove={() => void onRemoveEntity(item)}
            />
          )}
        </View>
      );
    },
    [busyId, columns, online, onRemoveAd, onRemoveEntity],
  );

  const { refreshing: pullRefreshing, onRefresh: onPullRefresh } = usePullRefresh(() => load(true));
  const discovery = favoriteDiscovery(activeType);
  const hasMore = totalPages > page;
  const footer = loadingMore ? (
    <LoadingState message="جارٍ تحميل المزيد…" />
  ) : hasMore ? (
    <View style={baseStyles.footer}>
      {loadMoreError ? <Notice>{loadMoreError}</Notice> : null}
      {online ? (
        <PrimaryButton
          label={loadMoreError ? 'إعادة المحاولة' : 'تحميل المزيد'}
          variant="secondary"
          onPress={() => void loadMore()}
        />
      ) : (
        <Notice tone="muted">اتصل بالإنترنت لتحميل بقية العناصر.</Notice>
      )}
    </View>
  ) : null;

  return (
    <ScreenFrame>
      <AppHeader
        title="المفضلة"
        right={
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy: refreshing, disabled: refreshing }}
            disabled={refreshing}
            onPress={() => void onPullRefresh()}
            style={baseStyles.headerLink}
          >
            <Text style={styles.link}>تحديث</Text>
          </Pressable>
        }
      />
      <View style={baseStyles.toolbar}>
        <SectionHeader title="محفوظاتك" subtitle="ارجع إلى ما حفظته أثناء التصفّح." />
        <FilterTabs
          options={[...FAVORITE_TABS]}
          value={activeType}
          onChange={switchTab}
          scrollable={width / Math.max(1, fontScale) < 310}
        />
      </View>
      <AppFlashList
        key={`${activeType}:${columns}`}
        numColumns={columns}
        refreshControl={
          <BrandRefreshControl
            refreshing={pullRefreshing || refreshing}
            onRefresh={() => void onPullRefresh()}
          />
        }
        data={items}
        keyExtractor={itemKey}
        renderItem={renderItem}
        extraData={`${busyId ?? ''}:${online}`}
        contentContainerStyle={columns === 2 ? baseStyles.gridContent : baseStyles.content}
        ListHeaderComponent={
          items.length > 0 || (!online && activeType !== 'ads') ? (
            <View style={baseStyles.listHeader}>
              {error && items.length ? <Notice tone="warning">{error}</Notice> : null}
              {!online && activeType !== 'ads' ? (
                <Notice tone="muted">اتصل بالإنترنت لإزالة العناصر من هذا القسم.</Notice>
              ) : null}
              {items.length ? (
                <Text tone="muted" size={12}>
                  {favoritesCountLabel(total, activeType)}
                </Text>
              ) : null}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          loading ? (
            <SkeletonList count={4} />
          ) : error ? (
            <ErrorState
              title="تعذر تحميل المفضلة"
              description={error}
              onAction={() => void load()}
            />
          ) : hasMore ? null : (
            <EmptyState
              icon="favorite"
              title={discovery.title}
              description={discovery.description}
              actionLabel={discovery.label}
              onAction={() => pushOnce(discovery.path)}
            />
          )
        }
        ListFooterComponent={footer}
        ItemSeparatorComponent={ListGapMd}
        onEndReached={() => {
          if (hasMore && !loadMoreError) void loadMore();
        }}
        onEndReachedThreshold={0.45}
      />
    </ScreenFrame>
  );
}

const baseStyles = StyleSheet.create({
  headerLink: {
    minHeight: sizes.touchTarget,
    minWidth: sizes.touchTarget,
    justifyContent: 'center',
    alignItems: 'center',
  },
  center: { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.lg },
  toolbar: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.x4l },
  listHeader: { gap: spacing.sm, marginBottom: spacing.md },
  gridContent: { paddingHorizontal: spacing.lg - spacing.xs, paddingBottom: spacing.x4l },
  gridCell: { flex: 1, paddingHorizontal: spacing.xs },
  footer: { gap: spacing.sm, marginTop: spacing.md },
});

const createThemeStyles = (colors: ColorPalette) =>
  StyleSheet.create({
    link: { color: colors.brand, ...typography.captionStrong },
  });
