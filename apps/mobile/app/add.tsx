import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { useState } from 'react';
import { pushOnce } from '@/lib/navigation';
import { useWindowDimensions, View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { ApiError } from '@/api/client';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyStore } from '@/features/commerce/commerce.api';
import { fetchMyActiveStoreMemberships } from '@/features/commerce/store-management.api';
import { fetchMyServiceProvider } from '@/features/services/providers.api';
import { Notice, PageShell, SectionHeader } from '@/components/ui';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { elevation, fontWeights, messageOverlays, radius, spacing, typography } from '@/theme/tokens';

type AddDestinationPath = '/ad-editor' | '/product-editor' | '/service-editor' | '/request-create' | '/sale-create' | '/my-store' | '/service-provider-profile';

type Destination = { title: string; description: string; path: AddDestinationPath; icon: GlyphName };

const marketItems: Destination[] = [
  { title: 'إضافة منتج', description: 'أضف منتجًا إلى متجر تملك صلاحية النشر فيه', path: '/product-editor', icon: 'product' },
  { title: 'إضافة خدمة', description: 'أنشئ قائمة خدمة من خلال ملف مقدم الخدمة', path: '/service-editor', icon: 'service' },
  { title: 'إنشاء طلب', description: 'اطلب خدمة أو منتجًا أو تأجيرًا', path: '/request-create', icon: 'clipboard' },
];

const manageItems: Destination[] = [
  { title: 'تسجيل عملية بيع', description: 'سجّل بيعًا يدويًا واحفظه للمزامنة عند عودة الإنترنت', path: '/sale-create', icon: 'wallet' },
  { title: 'إنشاء متجر أو تعديل بياناته', description: 'إدارة بيانات المتجر والشعار والغلاف', path: '/my-store', icon: 'store' },
  { title: 'إنشاء ملف مقدم خدمة', description: 'أنشئ ملف نشاطك وأدر خدماتك', path: '/service-provider-profile', icon: 'user' },
];

export default function AddScreen() {
  const { colors } = useAppTheme();
  const { width, fontScale } = useWindowDimensions();
  const tileWidth = width / Math.max(fontScale, 1) >= 360 ? '48.5%' : '100%';

  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const [checkingPath, setCheckingPath] = useState('');
  const [error, setError] = useState('');

  const open = async (path: AddDestinationPath) => {
    if (!user || !accessToken) { pushOnce('/login'); return; }
    if (checkingPath) return;
    setError('');
    if (path !== '/product-editor' && path !== '/service-editor') { pushOnce(path); return; }
    setCheckingPath(path);
    try {
      if (path === '/product-editor') {
        const ownedStore = await fetchMyStore(accessToken);
        if (ownedStore) { pushOnce('/product-editor'); return; }
        const memberships = await fetchMyActiveStoreMemberships(accessToken);
        const canPublish = memberships.some((membership) => membership.role === 'MANAGER' || membership.role === 'EDITOR');
        pushOnce(canPublish ? '/product-editor' : '/my-store');
        return;
      }
      // الخادم يردّ 404 عند عدم وجود ملف مقدم خدمة: هذا يعني "لا ملف بعد" وليس فشلًا.
      const provider = await fetchMyServiceProvider(accessToken).catch((e: unknown) => {
        if (e instanceof ApiError && (e.status === 404 || e.code === 'SELLER_NOT_FOUND' || e.code === 'SERVICE_PROVIDER_NOT_FOUND')) return null;
        throw e;
      });
      pushOnce(provider ? '/service-editor' : '/service-provider-profile');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر التحقق من صلاحية الإضافة. حاول مرة أخرى.');
    } finally {
      setCheckingPath('');
    }
  };

  const renderTile = (item: Destination) => (
    <Pressable
      key={item.path}
      accessibilityRole="button"
      accessibilityLabel={item.title}
      accessibilityHint={item.description}
      onPress={() => void open(item.path)}
      style={({ pressed }) => ({ width: tileWidth, backgroundColor: pressed ? colors.surfaceSecondary : colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.card, padding: spacing.lg, gap: spacing.sm, alignItems: 'flex-start', ...elevation.sm })}
    >
      <View style={{ width: 44, height: 44, borderRadius: radius.control, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
        <AppIcon name={item.icon} size={22} color={colors.brandOnSoft} />
      </View>
      <Text tone="ink" style={typography.bodyStrong}>{item.title}</Text>
      <Text tone="muted" style={typography.caption}>{item.description}</Text>
    </Pressable>
  );

  return (
    <PageShell title="إضافة جديد">
      {!user ? <Notice>سجّل الدخول أولًا حتى تتمكن من الإضافة. ستتمكن بعد تسجيل الدخول من متابعة النموذج المناسب.</Notice> : user.emailVerified === false ? <Notice tone="warning">بريدك الإلكتروني غير مؤكد. أكّده قبل إنشاء نشاط تجاري أو رفع محتوى يتطلب التحقق. <Text onPress={() => pushOnce('/verify-email')} style={{ color: colors.brand, fontWeight: fontWeights.bold }}>فتح التحقق</Text></Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {checkingPath ? <Notice tone="muted">جارٍ التحقق من صلاحية النشر…</Notice> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="إضافة إعلان"
        accessibilityHint="انشر إعلانًا جديدًا في السوق"
        onPress={() => void open('/ad-editor')}
        style={({ pressed }) => ({ backgroundColor: colors.brand, borderRadius: radius.card, padding: spacing.xl, gap: spacing.sm, alignItems: 'flex-start', opacity: pressed ? 0.9 : 1, ...elevation.md })}
      >
        <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: messageOverlays.onBrandMedium, alignItems: 'center', justifyContent: 'center' }}>
          <AppIcon name="megaphone" size={24} color={colors.onBrand} />
        </View>
        <Text tone="onBrand" style={typography.title}>إضافة إعلان</Text>
        <Text tone="onBrand" style={typography.caption}>انشر إعلانًا جديدًا في السوق وصولًا أسرع للمشترين</Text>
      </Pressable>
      <View style={{ gap: spacing.md }}>
        <SectionHeader title="نشر في السوق" subtitle="محتوى يراه المشترون والزوار" />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
          {marketItems.map(renderTile)}
        </View>
      </View>
      <View style={{ gap: spacing.md }}>
        <SectionHeader title="إدارة النشاط" subtitle="أدوات البائع ومقدم الخدمة" />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
          {manageItems.map(renderTile)}
        </View>
      </View>
    </PageShell>
  );
}
