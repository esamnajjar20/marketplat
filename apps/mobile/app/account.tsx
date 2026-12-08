import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { router } from 'expo-router';
import { toAppHref } from '@/lib/typed-navigation';
import { StyleSheet, View } from 'react-native';
import { useEffect, useState, useMemo, useSyncExternalStore } from 'react';
import { fetchMyStore } from '@/features/commerce/commerce.api';
import { fetchMyAdStats } from '@/features/ads/manage-ads.api';
import { fetchUnreadCounts } from '@/features/messaging/messaging.api';
import { formatNumber } from '@/lib/formatters';
import { fetchMyServiceProvider } from '@/features/services/providers.api';
import { fetchMySellerProfile } from '@/features/account/seller.api';
import { fetchMyActiveStoreMemberships } from '@/features/commerce/store-management.api';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { getRouteAccess, resolveNavigationCapabilities, getNavigationCapabilitiesRevision, subscribeNavigationCapabilities, type NavigationCapabilities } from '@/lib/navigation-policy';
import {
  ListRow,
  Notice,
  PageShell,
  PrimaryButton,
  SectionCard,
  SectionHeader,
} from '@/components/ui';
import { QUICK_ACTIONS, ESSENTIALS, groups, canShowStoreItem } from '@/features/account/account-destinations';
import { Avatar } from '@/components/ui/Avatar';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { AppIcon } from '@/components/Icons';
import { fontSizes, fontWeights, elevation, radius, sizes, spacing, typography, ux } from '@/theme/tokens';

type AccountActivityStats = {
  activeAds: number | null;
  soldAds: number | null;
  totalViews: number | null;
  favoritesCount: number | null;
  unreadMessages: number | null;
  loading: boolean;
  hasError: boolean;
};

export default function AccountScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const userId = user?.id ?? null;
  const capabilityRevision = useSyncExternalStore(
    subscribeNavigationCapabilities,
    getNavigationCapabilitiesRevision,
    getNavigationCapabilitiesRevision,
  );
  const [hasOwnedStore, setHasOwnedStore] = useState(false);
  const [canManageProducts, setCanManageProducts] = useState(false);
  const [capabilities, setCapabilities] = useState<NavigationCapabilities>({
    sellerWorkspace: false,
    storeMembership: false,
    serviceProvider: false,
  });
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [profilesVerificationFailed, setProfilesVerificationFailed] = useState(false);
  const [verificationRetry, setVerificationRetry] = useState(0);
  const [showAllDestinations, setShowAllDestinations] = useState(false);
  const [activityStatsRetry, setActivityStatsRetry] = useState(0);
  const [activityStats, setActivityStats] = useState<AccountActivityStats>({
    activeAds: null, soldAds: null, totalViews: null, favoritesCount: null,
    unreadMessages: null, loading: false, hasError: false,
  });

  useEffect(() => {
    let active = true;
    if (!accessToken || !userId) {
      setActivityStats({ activeAds: null, soldAds: null, totalViews: null, favoritesCount: null, unreadMessages: null, loading: false, hasError: false });
      return () => { active = false; };
    }
    setActivityStats({ activeAds: null, soldAds: null, totalViews: null, favoritesCount: null, unreadMessages: null, loading: true, hasError: false });
    void Promise.allSettled([fetchMyAdStats(accessToken), fetchUnreadCounts(accessToken)]).then(([adsResult, messagesResult]) => {
      if (!active) return;
      const ads = adsResult.status === 'fulfilled' ? adsResult.value : null;
      const unreadMessages = messagesResult.status === 'fulfilled' && typeof messagesResult.value.messages === 'number'
        ? messagesResult.value.messages
        : null;
      setActivityStats({
        activeAds: ads?.activeAds ?? null,
        soldAds: ads?.soldAds ?? null,
        totalViews: ads?.totalViews ?? null,
        favoritesCount: ads?.favoritesCount ?? null,
        unreadMessages,
        loading: false,
        hasError: !ads || unreadMessages === null,
      });
    }).catch(() => {
      if (active) setActivityStats((current) => ({ ...current, loading: false, hasError: true }));
    });
    return () => { active = false; };
  }, [accessToken, userId, activityStatsRetry]);

  useEffect(() => {
    let active = true;
    if (!accessToken || !userId || !showAllDestinations) {
      if (!accessToken || !userId) {
        setHasOwnedStore(false);
        setCanManageProducts(false);
        setCapabilities({ sellerWorkspace: false, storeMembership: false, serviceProvider: false });
      }
      setProfilesLoading(false);
      if (!accessToken || !userId) setProfilesVerificationFailed(false);
      return () => { active = false; };
    }

    setProfilesLoading(true);
    setProfilesVerificationFailed(false);
    void Promise.allSettled([
      fetchMyStore(accessToken),
      fetchMySellerProfile(accessToken, userId),
      fetchMyActiveStoreMemberships(accessToken),
      fetchMyServiceProvider(accessToken),
    ]).then(([storeResult, sellerResult, membershipsResult, providerResult]) => {
      if (!active) return;
      const ownedStore = storeResult.status === 'fulfilled' ? storeResult.value : null;
      const sellerProfile = sellerResult.status === 'fulfilled' ? sellerResult.value : null;
      const memberships = membershipsResult.status === 'fulfilled' ? membershipsResult.value : [];
      const providerProfile = providerResult.status === 'fulfilled' ? providerResult.value : null;
      setProfilesVerificationFailed([storeResult, sellerResult, membershipsResult, providerResult].some((result) => result.status === 'rejected'));
      setHasOwnedStore(Boolean(ownedStore));
      setCanManageProducts(Boolean(ownedStore) || memberships.some((membership) =>
        membership.role === 'MANAGER' || membership.role === 'EDITOR',
      ));
      setCapabilities(resolveNavigationCapabilities({
        hasSellerProfile: Boolean(sellerProfile),
        activeStoreMembershipCount: memberships.length,
        hasServiceProviderProfile: Boolean(providerProfile),
      }));
    }).finally(() => {
      if (active) setProfilesLoading(false);
    });
    return () => { active = false; };
  }, [accessToken, capabilityRevision, showAllDestinations, userId, verificationRetry]);

  const open = (path: string) => {
    if (getRouteAccess(path) === 'authenticated' && !user) {
      router.push(toAppHref(`/login?redirect=${encodeURIComponent(path)}`));
      return;
    }
    router.push(toAppHref(path));
  };

  const displayName =
    (user as { displayName?: string; name?: string } | null)?.displayName ||
    (user as { name?: string } | null)?.name ||
    user?.email?.split('@')[0] ||
    'زائر';

  const needsProfile = Boolean((user as { needsProfileCompletion?: boolean } | null)?.needsProfileCompletion);

  return (
    <PageShell title="حسابي">
      {/* بطاقة الملف */}
      <SectionCard
        onPress={user ? () => open('/profile') : undefined}
        style={styles.profileCard}
      >
        <View style={styles.profileAccent} />
        <View style={styles.profileRow}>
          {user ? (
            <Avatar uri={isAllowedMediaUrl(user.avatarUrl) ? user.avatarUrl : null} name={displayName} size="lg" style={styles.avatar} />
          ) : (
            <View style={styles.avatar}>
              <AppIcon name="user" size={30} color={colors.brand} />
            </View>
          )}
          <View style={styles.profileInfo}>
            <Text style={styles.profileName} numberOfLines={1}>
              {user ? displayName : 'مرحبًا بك في سوق غزة'}
            </Text>
            <Text style={styles.profileSub} numberOfLines={1}>
              {user
                ? user.email || 'اضغط لتعديل ملفك الشخصي'
                : 'سجّل الدخول للوصول إلى حسابك'}
            </Text>
            {user ? (
              <Text style={styles.profileHint}>عرض الملف ←</Text>
            ) : null}
          </View>
        </View>
        {!user ? (
          <View style={styles.guestBenefits}>
            {GUEST_BENEFITS.map((b) => (
              <View key={b.text} style={styles.guestBenefitRow}>
                <AppIcon name={b.icon} size={18} color={colors.brand} />
                <Text style={styles.guestBenefitText}>{b.text}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {!user ? (
          <PrimaryButton label="تسجيل الدخول" onPress={() => router.push('/login')} />
        ) : null}
        {!user ? (
          <PrimaryButton label="إنشاء حساب جديد" variant="secondary" onPress={() => router.push('/register')} />
        ) : null}
        {needsProfile ? (
          <PrimaryButton
            label="أكمل ملفك الشخصي"
            variant="secondary"
            onPress={() => router.push('/complete-profile')}
          />
        ) : null}
      </SectionCard>

      {/* اختصارات سريعة */}
      {user ? (
        <View style={styles.quickSection}>
          <SectionHeader title="الوصول السريع" />
          <View style={styles.quickGrid}>
            {QUICK_ACTIONS.map((action) => (
              <Pressable
                key={action.path}
                accessibilityRole="button"
                accessibilityLabel={action.title}
                onPress={() => open(action.path)}
                style={({ pressed }) => [styles.quickItem, pressed && styles.pressed]}
              >
                <View style={styles.quickIcon}>
                  <AppIcon name={action.icon as never} size={22} color={colors.brandOnSoft} />
                </View>
                <Text style={styles.quickLabel} numberOfLines={1}>
                  {action.title}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {user ? (
        <View style={styles.quickSection}>
          <SectionHeader title="ملخص نشاطك" subtitle="مؤشرات الإعلانات والرسائل والمفضلة" />
          <View style={styles.quickGrid}>
            {([
              { label: 'إعلانات نشطة', value: activityStats.activeAds, path: '/my-ads' },
              { label: 'إعلانات مباعة', value: activityStats.soldAds, path: '/my-ads' },
              { label: 'المشاهدات', value: activityStats.totalViews, path: '/my-ads' },
              { label: 'المفضلة', value: activityStats.favoritesCount, path: '/favorites' },
              { label: 'رسائل غير مقروءة', value: activityStats.unreadMessages, path: '/messages' },
            ]).map((item) => (
              <Pressable
                key={item.label}
                accessibilityRole="button"
                accessibilityLabel={`${item.label}: ${item.value === null ? 'غير متاح' : item.value}`}
                onPress={() => open(item.path)}
                style={({ pressed }) => [styles.statQuickItem, pressed && styles.pressed]}
              >
                <Text style={styles.statQuickValue}>{item.value === null ? '—' : formatNumber(item.value)}</Text>
                <Text style={styles.quickLabel} numberOfLines={2}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
          {activityStats.loading ? <Notice tone="muted">جارٍ تحميل ملخص النشاط…</Notice> : null}
          {activityStats.hasError ? (
            <View style={{ gap: spacing.xs }}>
              <Notice tone="warning">تعذر تحديث بعض مؤشرات النشاط. تظهر الشرطة بدل الصفر عندما لا تتوفر البيانات.</Notice>
              <PrimaryButton label="إعادة تحميل ملخص النشاط" variant="secondary" onPress={() => setActivityStatsRetry((value) => value + 1)} />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* أساسيات دائمًا ظاهرة */}
      {user ? (
        <View style={styles.group}>
          <SectionHeader title="الأساسيات" subtitle="ملفك وإعداداتك" />
          <View style={styles.listCard}>
            {ESSENTIALS.map((item, index) => (
              <View key={item.path}>
                <ListRow
                  title={item.title}
                  description={item.description}
                  onPress={() => open(item.path)}
                />
                {index < ESSENTIALS.length - 1 ? <View style={styles.rowDivider} /> : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* بقية الوجهات — مطوية */}
      {showAllDestinations
        ? groups.map((group) => {
            const remainingItems = group.items.filter((item) =>
              canShowStoreItem(item, user, capabilities, hasOwnedStore, canManageProducts),
            );
            if (!remainingItems.length) return null;
            return (
              <View key={group.title} style={styles.group}>
                <SectionHeader title={group.title} subtitle={group.subtitle} />
                <View style={styles.listCard}>
                  {remainingItems.map((item, index) => (
                    <View key={item.path}>
                      <ListRow
                        title={item.title}
                        description={item.description}
                        onPress={() => open(item.path)}
                      />
                      {index < remainingItems.length - 1 ? (
                        <View style={styles.rowDivider} />
                      ) : null}
                    </View>
                  ))}
                </View>
              </View>
            );
          })
        : null}

      {user ? (
        <PrimaryButton
          label={showAllDestinations ? 'إخفاء بقية الوجهات' : 'عرض كل وجهات الحساب'}
          variant="secondary"
          onPress={() => setShowAllDestinations((value) => !value)}
        />
      ) : null}

      {user && profilesLoading ? (
        <Notice tone="muted">جارٍ التحقق من صلاحيات البائع ومقدم الخدمة…</Notice>
      ) : null}
      {user && showAllDestinations && profilesVerificationFailed && !profilesLoading ? (
        <View style={styles.group}>
          <Notice tone="warning">تعذر التحقق من بعض صلاحيات المتجر أو الخدمات. أُخفيت الوجهات غير المؤكدة لحماية الحساب.</Notice>
          <PrimaryButton label="إعادة التحقق من الصلاحيات" variant="secondary" onPress={() => setVerificationRetry((value) => value + 1)} />
        </View>
      ) : null}
    </PageShell>
  );
}

const GUEST_BENEFITS = [
  { icon: 'add', text: 'انشر إعلانك مجانًا في دقائق' },
  { icon: 'messages', text: 'تواصل مع البائعين داخل التطبيق' },
  { icon: 'favorite', text: 'احفظ مفضلتك وتابع المتاجر' },
] as const;

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  profileCard: {
    gap: spacing.md,
    overflow: 'hidden',
    paddingTop: spacing.lg + 4,
  },
  profileAccent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 6,
    backgroundColor: colors.brand,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  avatar: {
    width: sizes.avatarLg ?? 64,
    height: sizes.avatarLg ?? 64,
    borderRadius: (sizes.avatarLg ?? 64) / 2,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.brandSoftActive ?? colors.border,
  },
  profileInfo: {
    flex: 1,
    alignItems: 'flex-start',
    gap: spacing.xs,
  },
  profileName: {
    ...typography.subtitle,
    color: colors.ink,
    textAlign: 'right',
    width: '100%',
  },
  profileSub: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    width: '100%',
  },
  profileHint: {
    ...typography.captionStrong,
    color: colors.brand,
    textAlign: 'right',
    marginTop: spacing.xxs,
  },
  quickSection: {
    gap: spacing.md,
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  statQuickItem: {
    width: '31%',
    minWidth: 100,
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 84,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    backgroundColor: colors.surface,
    borderRadius: radius.card ?? radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...elevation.sm,
  },
  statQuickValue: {
    color: colors.ink,
    fontSize: fontSizes[20],
    fontWeight: fontWeights.bold,
    fontVariant: ['tabular-nums'],
  },
  quickItem: {
    width: '31%',
    minWidth: 100,
    flexGrow: 1,
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.card ?? radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...elevation.sm,
  },
  quickIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.button,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickLabel: {
    ...typography.captionStrong,
    color: colors.ink,
    textAlign: 'center',
  },
  guestBenefits: { gap: spacing.sm, paddingVertical: spacing.xs },
  guestBenefitRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  guestBenefitText: { color: colors.ink, ...typography.body },
  group: {
    gap: spacing.md,
  },
  listCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.card ?? radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
    ...elevation.sm,
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginHorizontal: spacing.md,
  },
  pressed: {
    opacity: ux.pressedOpacity,
  },
});
