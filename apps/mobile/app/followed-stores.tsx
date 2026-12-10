import { useCallback, useMemo, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppText as Text } from '@/components/ui/AppText';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { RatingStars } from '@/components/ui/RatingStars';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import {
  AppHeader,
  Avatar,
  Badge,
  EmptyState,
  ErrorState,
  ListStaleError,
  LoadingState,
  PaginatedFooter,
  PrimaryButton,
  SearchBar,
  SectionCard,
  SectionHeader,
  SkeletonList,
} from '@/components/ui';
import {
  useAuthActions,
  useAuthSession,
  useAuthStatus,
  useAuthUser,
} from '@/features/auth/AuthContext';
import {
  fetchMyFollowedStores,
  toggleStoreFollow,
  type FollowedStoreRow,
} from '@/features/commerce/commerce.api';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { formatNumber } from '@/lib/formatters';
import { pushOnce } from '@/lib/navigation';
import { showToast } from '@/lib/toast';
import { useAppTheme } from '@/theme/ThemeProvider';
import { layout, radius, sizes, spacing } from '@/theme/tokens';

const PAGE_SIZE = 30;
const rowKey = (row: FollowedStoreRow) => row.store.id;

export default function FollowedStoresScreen() {
  const { user } = useAuthUser();
  const { isRestoring } = useAuthStatus();
  return (
    <ScreenFrame keyboardAvoiding>
      <AppHeader title="المتاجر التي أتابعها" />
      {isRestoring ? (
        <LoadingState message="جارٍ استعادة الجلسة…" />
      ) : user?.id ? (
        <FollowedStoreList key={user.id} userId={user.id} />
      ) : (
        <View style={styles.center}>
          <EmptyState
            icon="store"
            title="سجّل الدخول لعرض متابعاتك"
            description="ستجد هنا المتاجر التي تتابعها في حسابك."
            actionLabel="تسجيل الدخول"
            onAction={() => pushOnce('/login')}
          />
        </View>
      )}
    </ScreenFrame>
  );
}

function FollowedStoreList({ userId }: { userId: string }) {
  const { csrfToken } = useAuthSession();
  const { getAccessToken } = useAuthActions();
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const list = usePaginatedList<FollowedStoreRow>({
    key: userId,
    pageSize: PAGE_SIZE,
    fetchPage: async (page, signal) => {
      const token = getAccessToken();
      if (!token) throw new Error('انتهت جلسة الدخول. سجّل الدخول مجددًا.');
      const result = await fetchMyFollowedStores(token, page, PAGE_SIZE, signal);
      return {
        items: result.items,
        meta: { page: result.page, totalPages: result.totalPages, total: result.total },
      };
    },
    getItemKey: rowKey,
  });
  const { updateItems, refresh } = list;
  const unfollow = useCallback(
    async (row: FollowedStoreRow) => {
      const token = getAccessToken();
      if (!token || busyRef.current) return;
      busyRef.current = true;
      setBusyId(row.store.id);
      try {
        const result = await toggleStoreFollow(row.store.id, token, csrfToken);
        if (result.action === 'unfollowed') {
          updateItems((current) => current.filter((item) => rowKey(item) !== rowKey(row)));
          showToast(
            'تم إلغاء المتابعة',
            `لن يظهر «${row.store.name}» ضمن المتاجر التي تتابعها.`,
            'success',
          );
        } else {
          showToast(
            'تغيّرت حالة المتابعة',
            'حُدّثت القائمة وفق حالة المتابعة التي أكدها الخادم.',
            'info',
          );
        }
        // Restart offset-based pagination after a removal so a shifted row is not skipped.
        await refresh();
      } catch (cause) {
        showToast(
          'تعذّر إلغاء المتابعة',
          cause instanceof Error ? cause.message : 'حاول مرة أخرى.',
          'error',
        );
      } finally {
        busyRef.current = false;
        setBusyId(null);
      }
    },
    [csrfToken, getAccessToken, refresh, updateItems],
  );

  const term = query.trim().toLocaleLowerCase();
  const visible = useMemo(
    () =>
      term
        ? list.items.filter(
            ({ store }) =>
              store.name.toLocaleLowerCase().includes(term) ||
              (store.city ?? '').toLocaleLowerCase().includes(term),
          )
        : list.items,
    [list.items, term],
  );
  const showFilter = list.items.length > 0 || Boolean(term);

  return (
    <AppFlashList
      data={visible}
      keyExtractor={rowKey}
      contentContainerStyle={styles.content}
      ItemSeparatorComponent={ListGapMd}
      refreshControl={
        <BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void refresh()} />
      }
      ListHeaderComponent={
        <View style={styles.header}>
          <SectionHeader title="متابعاتك" subtitle="ارجع بسرعة إلى المتاجر التي تتابعها." />
          {showFilter ? (
            <>
              <SearchBar
                value={query}
                onChangeText={setQuery}
                onSubmit={Keyboard.dismiss}
                placeholder="اسم المتجر أو المدينة"
                accessibilityLabel="ابحث في المتابعات باسم المتجر أو المدينة"
              />
              {term && list.hasNextPage && !list.error ? (
                <Text tone="muted" size={12}>
                  البحث في المتاجر المحمّلة. حمّل المزيد لتوسيع النتائج.
                </Text>
              ) : null}
            </>
          ) : null}
          <ListStaleError list={list} />
        </View>
      }
      ListEmptyComponent={
        list.loading ? (
          <SkeletonList count={3} />
        ) : list.error && !list.items.length ? (
          <ErrorState
            title="تعذر تحميل المتابعات"
            description={list.error}
            onAction={() => void list.retry()}
          />
        ) : term ? (
          <EmptyState
            icon="search"
            title="لا توجد متاجر مطابقة"
            description={
              list.hasNextPage
                ? 'يمكنك تحميل المزيد أو تجربة اسم آخر.'
                : 'جرّب اسم متجر أو مدينة مختلفة.'
            }
            actionLabel="مسح البحث"
            onAction={() => setQuery('')}
          />
        ) : list.hasNextPage || list.refreshing ? null : (
          <EmptyState
            icon="store"
            title="لم تتابع أي متجر بعد"
            description="افتح متجرًا يهمك واضغط «متابعة» ليظهر هنا."
            actionLabel="اكتشاف المتاجر"
            onAction={() => pushOnce('/stores')}
          />
        )
      }
      renderItem={({ item }) => (
        <FollowedStoreCard
          store={item.store}
          busy={busyId === item.store.id}
          locked={busyId !== null}
          onUnfollow={() => void unfollow(item)}
        />
      )}
      ListFooterComponent={
        list.error ? null : <PaginatedFooter list={list} moreLabel="تحميل متاجر إضافية" />
      }
    />
  );
}

function FollowedStoreCard({
  store,
  busy,
  locked,
  onUnfollow,
}: {
  store: FollowedStoreRow['store'];
  busy: boolean;
  locked: boolean;
  onUnfollow: () => void;
}) {
  const { colors } = useAppTheme();
  const rating = store.sellerProfile?.averageRating;
  const ratingCount = store.sellerProfile?.totalRatings ?? 0;
  const followers = store._count?.followers;
  const showRating = rating != null && Number.isFinite(Number(rating)) && ratingCount > 0;
  const showTrust = store.sellerProfile?.verified || typeof store.isOpen === 'boolean';
  return (
    <SectionCard>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`فتح متجر ${store.name}`}
        onPress={() => pushOnce({ pathname: '/stores/[id]', params: { id: store.id } })}
        style={({ pressed }) => [
          styles.storeLink,
          pressed && { backgroundColor: colors.surfaceSecondary },
        ]}
      >
        <Avatar name={store.name} uri={store.logoUrl} size="lg" />
        <View style={styles.storeName}>
          <Text tone="ink" strong size={16}>
            {store.name}
          </Text>
          {store.city ? (
            <Text tone="muted" size={13}>
              {store.city}
            </Text>
          ) : null}
        </View>
        <View accessible={false} importantForAccessibility="no-hide-descendants">
          <AppIcon name="forward" size={20} color={colors.muted} />
        </View>
      </Pressable>
      {showTrust ? (
        <View style={styles.meta}>
          {store.sellerProfile?.verified ? <Badge label="موثّق" tone="success" /> : null}
          {typeof store.isOpen === 'boolean' ? (
            <Badge
              label={store.isOpen ? 'مفتوح الآن' : 'مغلق الآن'}
              tone={store.isOpen ? 'brand' : 'muted'}
            />
          ) : null}
        </View>
      ) : null}
      {store.description?.trim() ? (
        <Text tone="muted" size={13} numberOfLines={2}>
          {store.description}
        </Text>
      ) : null}
      {showRating || typeof followers === 'number' ? (
        <View style={styles.meta}>
          {showRating ? <RatingStars score={rating} count={ratingCount} /> : null}
          {typeof followers === 'number' ? (
            <Text tone="muted" size={12}>
              المتابعون: {formatNumber(followers, 0)}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={[styles.actions, { borderTopColor: colors.border }]}>
        <PrimaryButton
          label={`إلغاء متابعة ${store.name}`}
          variant="ghost"
          disabled={locked}
          busy={busy}
          onPress={onUnfollow}
        />
      </View>
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', paddingHorizontal: layout.pageHorizontal },
  content: {
    paddingHorizontal: layout.pageHorizontal,
    paddingTop: spacing.md,
    paddingBottom: spacing.x4l,
  },
  header: { gap: spacing.md, marginBottom: spacing.lg },
  storeLink: {
    minHeight: sizes.touchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radius.control,
  },
  storeName: { flex: 1, minWidth: 0, gap: spacing.xxs },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  actions: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.xs },
});
