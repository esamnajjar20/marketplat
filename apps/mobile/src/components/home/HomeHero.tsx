import { memo, useMemo } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { DrawerMenuButton } from '@/components/MobileDrawer';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { Avatar } from '@/components/ui/Avatar';
import { AppText as Text } from '@/components/ui/AppText';
import { useAuthUser } from '@/features/auth/AuthContext';
import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { getRouteAccess } from '@/lib/navigation-policy';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { useAppTheme } from '@/theme/ThemeProvider';
import { elevation, fontSizes, fontWeights, radius, spacing, ux, type ColorPalette } from '@/theme/tokens';

export type HomeHeroProps = {
  user: ReturnType<typeof useAuthUser>['user'];
  isRestoring: boolean;
  query: string;
  onChangeQuery: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
};

/**
 * شريط البطل للرئيسية: هوية السوق + ترحيب + بحث بارز + دعوة لإضافة إعلان.
 * الترويسة الملوّنة الممتدة من حافة لحافة كما في OLX/dubizzle، وصورة الحساب
 * الدائرية (Avatar الموحد) أعلى الشاشة كما في Facebook Marketplace.
 * يمتد سالبًا فوق حشوة محتوى القائمة فيبدو شريطًا كامل العرض.
 */
export const HomeHero = memo(function HomeHero({
  user,
  isRestoring,
  query,
  onChangeQuery,
  onSubmit,
  onClear,
}: HomeHeroProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const firstName = user?.name?.trim().split(/\s+/)[0] || '';

  const openAccount = () => pushOnce(user ? '/account' : '/login');
  const openPostAd = () => {
    if (!user && getRouteAccess('/ad-editor') === 'authenticated') {
      pushOnce(toAppHref(`/login?redirect=${encodeURIComponent('/ad-editor')}`));
      return;
    }
    pushOnce('/ad-editor');
  };

  return (
    <View style={styles.band}>
      {/* الصف العلوي: الهوية + القائمة + الحساب */}
      <View style={styles.topRow}>
        <View style={styles.brandRow}>
          <View style={styles.logo}>
            <Text style={styles.logoText}>م</Text>
          </View>
          <View style={styles.brandTextCol}>
            <Text style={styles.brandName}>MarketPlat</Text>
            <Text style={styles.brandSubtitle}>سوقك المحلي</Text>
          </View>
        </View>
        <View style={styles.actionsRow}>
          <DrawerMenuButton />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={user ? 'فتح حسابي' : 'تسجيل الدخول'}
            disabled={isRestoring}
            onPress={openAccount}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            {user ? (
              <Avatar
                uri={isAllowedMediaUrl(user.avatarUrl) ? user.avatarUrl : null}
                name={user.name}
                size="md"
              />
            ) : (
              <View style={styles.loginPill}>
                <Text style={styles.loginPillText}>{isRestoring ? '…' : 'دخول'}</Text>
              </View>
            )}
          </Pressable>
        </View>
      </View>

      {/* ترحيب واضح الهرمية */}
      <View style={styles.greetingBlock}>
        <Text style={styles.greeting}>
          {user && firstName ? `أهلًا، ${firstName}` : 'أهلًا بك في سوقك المحلي'}
        </Text>
        <Text style={styles.greetingSub}>ابحث في الإعلانات والمنتجات والخدمات والمتاجر القريبة منك</Text>
      </View>

      {/* بحث بارز بحبة واحدة */}
      <View style={styles.searchBox}>
        <AppIcon name="search" size={20} color={colors.muted} />
        <TextInput
          allowFontScaling
          accessibilityLabel="ابحث في الإعلانات والمنتجات والخدمات والمتاجر"
          maxFontSizeMultiplier={1.3}
          value={query}
          onChangeText={onChangeQuery}
          onSubmitEditing={() => { onSubmit(); }}
          placeholder="ابحث عن إعلان أو منتج أو خدمة أو متجر…"
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          style={styles.searchInput}
          textAlign="right"
        />
        {query.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="مسح البحث" onPress={onClear} hitSlop={8}>
            <AppIcon name="close" size={22} color={colors.muted} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تنفيذ البحث"
          onPress={() => { onSubmit(); }}
          style={({ pressed }) => [styles.searchSubmit, pressed && styles.pressed]}
        >
          <Text style={styles.searchSubmitText}>بحث</Text>
        </Pressable>
      </View>

      {/* دعوة البيع الأساسية (نمط OLX «بيع الآن» وFacebook «Sell») */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="أضف إعلانك مجانًا"
        onPress={openPostAd}
        style={({ pressed }) => [styles.sellCta, pressed && styles.pressed]}
      >
        <View style={styles.sellCtaIcon}>
          <AppIcon name="add" size={18} color={colors.brand} />
        </View>
        <Text style={styles.sellCtaText}>أضف إعلانك مجانًا</Text>
      </Pressable>
    </View>
  );
});

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  band: {
    backgroundColor: colors.brandSoft,
    marginHorizontal: -spacing.lg,
    marginTop: -spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    borderBottomLeftRadius: radius.hero,
    borderBottomRightRadius: radius.hero,
    gap: spacing.md,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    gap: spacing.sm,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
  },
  logo: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoText: {
    color: colors.onBrand,
    fontSize: fontSizes[20],
    fontWeight: fontWeights.bold,
  },
  brandTextCol: { gap: spacing.xxs },
  brandName: {
    color: colors.ink,
    fontSize: fontSizes[17],
    fontWeight: fontWeights.bold,
    textAlign: 'right',
  },
  brandSubtitle: {
    color: colors.brandOnSoft,
    fontSize: fontSizes[12],
    textAlign: 'right',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  loginPill: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loginPillText: {
    color: colors.onBrand,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.bold,
  },
  greetingBlock: { gap: spacing.xxs },
  greeting: {
    color: colors.ink,
    fontSize: fontSizes[20],
    fontWeight: fontWeights.bold,
    textAlign: 'right',
  },
  greetingSub: {
    color: colors.brandOnSoft,
    fontSize: fontSizes[13],
    textAlign: 'right',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    gap: spacing.sm,
    ...elevation.md,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    color: colors.ink,
    fontSize: fontSizes[15],
    paddingVertical: spacing.sm,
  },
  searchSubmit: {
    backgroundColor: colors.brand,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchSubmitText: {
    color: colors.onBrand,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.bold,
  },
  sellCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 50,
    borderRadius: radius.xl,
    backgroundColor: colors.brand,
    ...elevation.sm,
  },
  sellCtaIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sellCtaText: {
    color: colors.onBrand,
    fontSize: fontSizes[15],
    fontWeight: fontWeights.bold,
  },
});
