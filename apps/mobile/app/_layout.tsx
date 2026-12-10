import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import '@/lib/network-config';
import { useEffect, type ReactNode } from 'react';
import { router, Stack, usePathname, type ErrorBoundaryProps } from 'expo-router';
import { I18nManager, Platform, View } from 'react-native';
import { Spinner, OfflineBanner } from '@/components/ui';
import { SafeAreaView } from 'react-native-safe-area-context';
import BottomNavigation from '@/components/BottomNavigation';
import { MobileDrawerProvider } from '@/components/MobileDrawer';
import { StatusBar } from 'expo-status-bar';
import { radius, sizes, spacing, typography } from '@/theme/tokens';
import { COPY } from '@/lib/copy';
import { AppThemeProvider, useAppTheme, useAppThemeColors } from '@/theme/ThemeProvider';
import { AuthProvider, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { ConnectivityProvider, useIsOnline } from '@/lib/connectivity';
import { isNetworkErrorMessage } from '@/lib/network-error';
import { requiresAuthenticatedUser } from '@/lib/navigation-policy';
import { OutboxSyncLifecycleBridge } from '@/storage/OutboxSyncLifecycleBridge';
import { FavoritesSyncLifecycleBridge } from '@/features/ads/FavoritesSyncLifecycleBridge';
import { ChatMessageOutboxLifecycleBridge } from '@/storage/ChatMessageOutboxLifecycleBridge';
import { NativePushLifecycleBridge } from '@/features/notifications/NativePushLifecycleBridge';
import { OfflineCacheNotice } from '@/components/OfflineCacheNotice';
import { WorkspaceTabs } from '@/components/navigation/WorkspaceTabs';
import { ToastHost } from '@/components/ToastHost';
import { ConfirmHost } from '@/components/ConfirmHost';
import { captureException, initErrorReporting } from '@/lib/error-reporting';
import { DeferredMount } from '@/components/DeferredMount';
import { useDeferredStartupMaintenance } from '@/lib/startup-maintenance';
import { startJsFpsMonitor } from '@/lib/perf-monitor';

// Initialize before the first React render so early native/JS failures are captured.
initErrorReporting({ dsn: process.env.EXPO_PUBLIC_SENTRY_DSN });

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const colors = useAppThemeColors();
  // Defaults to true when ConnectivityProvider is not mounted (this boundary
  // replaces the tree), so classification then rests on the error message.
  const isOnline = useIsOnline();
  if (__DEV__) console.error('[ErrorBoundary]', error);
  useEffect(() => {
    captureException(error, { boundary: 'root' });
  }, [error]);
  // MOBILE-OFFLINE-ERROR-01: on intermittent links the most common cause of
  // a root-level throw is a failed fetch, not an app bug. Match the web's
  // OfflineErrorNotice: network-specific copy instead of the generic
  // "unexpected error" that reads as "the app is broken".
  const networkRelated = !isOnline || isNetworkErrorMessage(error?.message);
  const title = networkRelated ? COPY.offlineErrorTitle : COPY.unexpectedErrorTitle;
  const hint = networkRelated ? COPY.offlineErrorHint : COPY.unexpectedErrorHint;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.xl,
        gap: spacing.sm,
        backgroundColor: colors.canvas,
      }}
    >
      <Text style={{ ...typography.title, color: colors.ink, textAlign: 'center' }}>{title}</Text>
      <Text style={{ ...typography.body, color: colors.muted, textAlign: 'center' }}>{hint}</Text>
      <Pressable
        onPress={retry}
        accessibilityRole="button"
        accessibilityLabel={COPY.retryAction}
        style={{
          marginTop: spacing.lg,
          backgroundColor: colors.brand,
          paddingHorizontal: spacing.xxl,
          borderRadius: radius.button,
          minHeight: sizes.buttonHeight,
          justifyContent: 'center',
        }}
      >
        <Text style={{ ...typography.button, color: colors.onBrand }}>{COPY.retryAction}</Text>
      </Pressable>
    </View>
  );
}

function RootChrome({ children }: { children: ReactNode }) {
  // BottomNavigation self-manages visibility via isBottomNavigationHidden.
  const isOnline = useIsOnline();
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { isRestoring } = useAuthStatus();
  const pathname = usePathname();
  const isPrivateRoute = requiresAuthenticatedUser(pathname);
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  const needsProfileCompletion = Boolean(user?.needsProfileCompletion);
  const isWithin = (base: string) => normalizedPath === base || normalizedPath.startsWith(`${base}/`);
  const workspace: 'services' | 'activity' | 'settings' | 'store' | 'sales' | null =
    ['/my-services', '/service-requests', '/appointments', '/service-provider-analytics', '/service-editor', '/appointment-create'].some(isWithin)
      ? 'services'
      : ['/activity', '/my-ads', '/my-requests', '/my-reports'].some(isWithin)
        ? 'activity'
        : ['/settings', '/security', '/sessions', '/notifications', '/blocked-users'].some(isWithin)
          ? 'settings'
          : ['/my-store', '/seller-dashboard', '/my-products', '/product-editor', '/store-collections', '/store-promotions', '/store-team', '/store-invites', '/store-hours', '/my-store-analytics'].some(isWithin)
            ? 'store'
            : ['/my-sales', '/customers', '/debts', '/installments', '/sale-create', '/sales', '/sales-costs', '/sales-insights'].some(isWithin)
              ? 'sales'
              : null;

  useEffect(() => {
    if (isRestoring || !needsProfileCompletion || normalizedPath === '/complete-profile') return;
    router.replace('/complete-profile');
  }, [isRestoring, needsProfileCompletion, normalizedPath]);

  useEffect(() => {
    if (!isPrivateRoute || isRestoring || user) return;
    // صفحة إجراء هدام لا تصلح وجهة بعد تسجيل الدخول (مثلا بعد حذف الحساب يُمسح المستخدم وهذه الصفحة ما زالت مفتوحة).
    if (normalizedPath === '/delete-account') { router.replace('/login'); return; }
    router.replace({ pathname: '/login', params: { redirect: pathname } });
  }, [isPrivateRoute, isRestoring, normalizedPath, pathname, user]);

  // Do not mount private screens while the stored session is being restored,
  // and do not expose marketplace screens before required onboarding completes.
  const blockPrivateScreen = isPrivateRoute && (isRestoring || !user);
  const blockIncompleteProfile = needsProfileCompletion && normalizedPath !== '/complete-profile';

  return (
    <MobileDrawerProvider>
      <View style={{ flex: 1, backgroundColor: colors.canvas }}>
        {!isOnline ? (
          <SafeAreaView edges={['top']} style={{ backgroundColor: colors.warningSoft }}>
            <OfflineBanner visible />
          </SafeAreaView>
        ) : null}
        <OfflineCacheNotice />
        <View style={{ flex: 1 }}>{children}</View>
        {workspace ? <View style={{ backgroundColor: colors.canvas, paddingHorizontal: spacing.md, paddingTop: spacing.xs, paddingBottom: spacing.xs, zIndex: 2 }}><WorkspaceTabs workspace={workspace} /></View> : null}
        <BottomNavigation />
        <ToastHost />
        <ConfirmHost />
        {blockPrivateScreen || blockIncompleteProfile ? (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="جارٍ التحقق من جلسة الدخول"
            pointerEvents="auto"
            style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.canvas }}
          >
            <Spinner color={colors.brand} size="large" />
          </View>
        ) : null}
      </View>
    </MobileDrawerProvider>
  );
}

function RootLayoutContent() {
  const { colors: palette, isDark } = useAppTheme();
  useDeferredStartupMaintenance();
  useEffect(() => startJsFpsMonitor(), []);
  // Native RTL is the source of truth. Horizontal row layouts in app/src were
  // migrated from manual reversed rows to normal rows so Yoga mirrors them exactly once.
  // React Native persists this setting; a native restart is required to apply it.
  useEffect(() => {
    if (Platform.OS !== 'web') {
      I18nManager.allowRTL(true);
      I18nManager.forceRTL(true);
    }
  }, []);

  return (
    <ConnectivityProvider>
      <AuthProvider>
        {/* جسور المزامنة الخلفية تُركَّب بعد أول رسم؛ Push يبقى فوريًا لالتقاط النقر البارد على إشعار. */}
        <DeferredMount>
          <OutboxSyncLifecycleBridge />
          <FavoritesSyncLifecycleBridge />
          <ChatMessageOutboxLifecycleBridge />
        </DeferredMount>
        <NativePushLifecycleBridge />
        <StatusBar style={isDark ? "light" : "dark"} />
        <RootChrome>
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: palette.canvas },
              // Native RTL mirrors the navigation transition; push screens enter from the right.
              animation: 'slide_from_right',
              animationDuration: 260,
              gestureEnabled: true,
              fullScreenGestureEnabled: true,
              // يقلل عمل الشاشات غير المرئية
              freezeOnBlur: true,
            }}
          >
            {/* التبويبات الرئيسية: انتقال ألطف بدون إحساس «دفع» ثقيل */}
            <Stack.Screen name="index" options={{ animation: 'fade', animationDuration: 180 }} />
            <Stack.Screen name="explore" options={{ animation: 'fade', animationDuration: 180 }} />
            <Stack.Screen name="add" options={{ animation: 'fade', animationDuration: 180 }} />
            <Stack.Screen name="messages" options={{ animation: 'fade', animationDuration: 180 }} />
            <Stack.Screen name="account" options={{ animation: 'fade', animationDuration: 180 }} />
            {/* نماذج / محررات: من الأسفل */}
            <Stack.Screen name="login" options={{ animation: 'slide_from_bottom', animationDuration: 280 }} />
            <Stack.Screen name="register" options={{ animation: 'slide_from_bottom', animationDuration: 280 }} />
            <Stack.Screen name="ad-editor" options={{ animation: 'slide_from_bottom', animationDuration: 280 }} />
            <Stack.Screen name="product-editor" options={{ animation: 'slide_from_bottom', animationDuration: 280 }} />
            <Stack.Screen name="service-editor" options={{ animation: 'slide_from_bottom', animationDuration: 280 }} />
          </Stack>
        </RootChrome>
      </AuthProvider>
    </ConnectivityProvider>
  );
}

export default function RootLayout() {
  return (
    <AppThemeProvider>
      <RootLayoutContent />
    </AppThemeProvider>
  );
}
