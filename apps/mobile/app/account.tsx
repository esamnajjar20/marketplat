import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { pushOnce } from '@/lib/navigation';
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
  Notice,
  PageShell,
  PrimaryButton,
  SectionCard,
  SectionHeader,
} from '@/components/ui';
import { QUICK_ACTIONS, ESSENTIALS, groups, canShowStoreItem } from '@/features/account/account-destinations';
import { Avatar } from '@/components/ui/Avatar';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import type { GlyphName } from '@/components/Icons';
import { AccountActionRow, AccountGlyph } from '@/components/account/AccountVisuals';
import { radius, spacing, typography } from '@/theme/tokens';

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
      pushOnce(toAppHref(`/login?redirect=${encodeURIComponent(path)}`));
      return;
    }
    pushOnce(toAppHref(path));
  };

  const displayName =
    (user as { displayName?: string; name?: string } | null)?.displayName ||
    (user as { name?: string } | null)?.name ||
    user?.email?.split('@')[0] ||
    'زائر';

  const needsProfile = Boolean((user as { needsProfileCompletion?: boolean } | null)?.needsProfileCompletion);

  return (
    <PageShell title="حسابي">
      <SectionCard style={user ? styles.identity : styles.guestCard}>
        {user ? (
          <AccountActionRow
            title={displayName}
            accessibilityLabel={`عرض الملف الشخصي: ${displayName}`}
            description={user.email || 'البيانات الشخصية والصورة'}
            icon={<Avatar uri={isAllowedMediaUrl(user.avatarUrl) ? user.avatarUrl : null} name={displayName} size="lg" />}
            onPress={() => open('/profile')}
            last
          />
        ) : (
          <>
            <AccountGlyph icon="account" tone="phones" large />
            <Text accessibilityRole="header" style={styles.welcome}>مرحبًا بك في سوق غزة</Text>
            <Text tone="muted" size={14}>سجّل دخولك لتنشر إعلانًا وتراسل البائعين وتحفظ مفضلتك.</Text>
            <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
            <PrimaryButton label="إنشاء حساب" variant="secondary" onPress={() => pushOnce('/register')} />
          </>
        )}
        {needsProfile ? (
          <View style={styles.finishProfile}>
            <PrimaryButton label="أكمل ملفك الشخصي" variant="secondary" onPress={() => pushOnce('/complete-profile')} />
          </View>
        ) : null}
      </SectionCard>

      {user ? (
        <>
          <View style={styles.group}>
            <SectionHeader title="وصول سريع" subtitle="تابع إعلاناتك ورسائلك وطلباتك" />
            <View style={styles.grid}>
              {QUICK_ACTIONS.map(({ title, path }) => {
                const visual = quickVisuals[path] ?? { icon: 'account', tone: 'other' };
                return (
                  <Pressable key={path} accessibilityRole="button" accessibilityLabel={title} onPress={() => open(path)}
                    style={({ pressed }) => [styles.tile, pressed && styles.pressed]}>
                    <AccountGlyph icon={visual.icon} tone={visual.tone} />
                    <Text style={styles.tileText}>{title}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.group}>
            <SectionHeader title="ملخص النشاط" />
            <View style={[styles.panel, styles.stats]}>
              {[
                { label: 'إعلانات نشطة', value: activityStats.activeAds, path: '/my-ads' },
                { label: 'إعلانات مباعة', value: activityStats.soldAds, path: '/my-ads' },
                { label: 'المشاهدات', value: activityStats.totalViews, path: '/my-ads' },
                { label: 'المفضلة', value: activityStats.favoritesCount, path: '/favorites' },
                { label: 'رسائل غير مقروءة', value: activityStats.unreadMessages, path: '/messages' },
              ].map(({ label, value, path }) => (
                <Pressable key={label} accessibilityRole="button"
                  accessibilityLabel={`${label}: ${value === null ? 'غير متاح' : formatNumber(value)}`}
                  onPress={() => open(path)} style={({ pressed }) => [styles.stat, pressed && styles.pressed]}>
                  <Text style={styles.statValue}>{value === null ? '—' : formatNumber(value)}</Text>
                  <Text style={styles.statLabel}>{label}</Text>
                </Pressable>
              ))}
            </View>
            {activityStats.loading ? <Notice tone="muted">جارٍ تحميل ملخص النشاط…</Notice> : null}
            {activityStats.hasError ? (
              <>
                <Notice tone="warning">تعذر تحديث بعض الأرقام. تظهر الشرطة عندما لا تتوفر قيمة.</Notice>
                <PrimaryButton label="إعادة تحميل الملخص" variant="secondary" onPress={() => setActivityStatsRetry((value) => value + 1)} />
              </>
            ) : null}
          </View>

          <View style={styles.group}>
            <SectionHeader title="ملفك وإعداداتك" />
            <View style={styles.panel}>
              {ESSENTIALS.map(({ title, description, path }, index) => {
                const visual = essentialVisuals[path] ?? { icon: 'account', tone: 'other' };
                return <AccountActionRow key={path} title={title} description={description}
                  icon={<AccountGlyph icon={visual.icon} tone={visual.tone} />}
                  onPress={() => open(path)} last={index === ESSENTIALS.length - 1} />;
              })}
            </View>
          </View>

          <View style={styles.panel}>
            <AccountActionRow title="المزيد من أدوات الحساب" description="البيع والمتاجر والخدمات والخصوصية"
              icon={<AccountGlyph icon="menu" tone="other" />} expanded={showAllDestinations} last
              onPress={() => setShowAllDestinations((value) => !value)} />
          </View>
          {showAllDestinations ? (
            <>
              {profilesLoading ? <Notice tone="muted">جارٍ التحقق من صلاحيات البائع ومقدم الخدمة…</Notice> : null}
              {profilesVerificationFailed && !profilesLoading ? (
                <View style={styles.group}>
                  <Notice tone="warning">تعذر التحقق من بعض الصلاحيات. لا تظهر الأدوات التي لم نتأكد من إتاحتها لحسابك.</Notice>
                  <PrimaryButton label="إعادة التحقق من الصلاحيات" variant="secondary" onPress={() => setVerificationRetry((value) => value + 1)} />
                </View>
              ) : null}
              {groups.map(({ title, subtitle, items }) => {
                const visibleItems = items.filter((item) => canShowStoreItem(item, user, capabilities, hasOwnedStore, canManageProducts));
                if (!visibleItems.length) return null;
                return (
                  <View key={title} style={styles.group}>
                    <SectionHeader title={title} subtitle={subtitle} />
                    <View style={styles.panel}>
                      {visibleItems.map(({ title: rowTitle, description, path }, index) => (
                        <AccountActionRow key={path} title={rowTitle} description={description}
                          onPress={() => open(path)} last={index === visibleItems.length - 1} />
                      ))}
                    </View>
                  </View>
                );
              })}
            </>
          ) : null}
        </>
      ) : null}
    </PageShell>
  );
}

type ActionVisual = { icon: GlyphName; tone: string };
const quickVisuals: Partial<Record<string, ActionVisual>> = {
  '/messages': { icon: 'messages', tone: 'phones' },
  '/notifications': { icon: 'notification', tone: 'electronics' },
  '/my-ads': { icon: 'ads', tone: 'books-education' },
  '/favorites': { icon: 'favorite', tone: 'fashion' },
  '/my-sales': { icon: 'orders', tone: 'furniture' },
  '/orders': { icon: 'package', tone: 'vehicles' },
};
const essentialVisuals: Partial<Record<string, ActionVisual>> = {
  '/profile': { icon: 'account', tone: 'phones' },
  '/settings': { icon: 'settings', tone: 'other' },
  '/activity': { icon: 'time', tone: 'electronics' },
  '/following': { icon: 'following', tone: 'vehicles' },
};

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  identity: { padding: 0, overflow: 'hidden', gap: 0 },
  finishProfile: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  guestCard: { alignItems: 'stretch', gap: spacing.md, padding: spacing.xl },
  welcome: { ...typography.title, color: colors.ink, textAlign: 'right' },
  group: { gap: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  panel: {
    backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border, borderRadius: radius.card, overflow: 'hidden',
  },
  tile: {
    flexGrow: 1, flexBasis: '30%', minWidth: 88, minHeight: 78,
    alignItems: 'center', justifyContent: 'center', gap: spacing.xs,
    padding: spacing.sm, backgroundColor: colors.surface, borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  tileText: { ...typography.captionStrong, textAlign: 'center', color: colors.ink },
  pressed: { backgroundColor: colors.brandSoft },
  stats: { flexDirection: 'row', flexWrap: 'wrap', padding: spacing.xs },
  stat: {
    flexGrow: 1, flexBasis: '30%', minWidth: 86, minHeight: 58, justifyContent: 'center',
    alignItems: 'center', gap: spacing.xxs, padding: spacing.sm, borderRadius: radius.control,
  },
  statValue: { ...typography.title, color: colors.ink, textAlign: 'center', fontVariant: ['tabular-nums'] },
  statLabel: { ...typography.caption, color: colors.muted, textAlign: 'center' },
});
