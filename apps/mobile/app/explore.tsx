import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';

import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { PageShell } from '@/components/ui';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { elevation, radius, spacing, typography } from '@/theme/tokens';

type Destination = { title: string; description: string; path: string; icon: GlyphName };

/**
 * Keep mobile discovery aligned with frontend/lib/navigation.ts BROWSE_LINKS.
 * The web's home destination is intentionally excluded because it has its own
 * bottom-tab destination. Do not add account/workspace destinations here.
 */
const items: Destination[] = [
  { title: 'البحث', description: 'ابحث في الإعلانات والمنتجات والخدمات والمتاجر', path: '/search', icon: 'search' },
  { title: 'الإعلانات', description: 'تصفح الإعلانات المنشورة في السوق', path: '/ads', icon: 'ads' },
  { title: 'المنتجات', description: 'تصفح المنتجات المعروضة للبيع', path: '/products', icon: 'product' },
  { title: 'الخدمات', description: 'اكتشف الخدمات المتاحة', path: '/services', icon: 'service' },
  { title: 'سوق الطلبات', description: 'اعرف ما يبحث عنه الآخرون وقدّم عرضك', path: '/requests', icon: 'clipboard' },
  { title: 'المتاجر', description: 'اكتشف المتاجر المحلية وتابعها', path: '/stores', icon: 'store' },
  { title: 'مقدمو الخدمة', description: 'اعثر على مقدم الخدمة المناسب', path: '/service-providers', icon: 'user' },
  { title: 'أفضل البائعين', description: 'تعرّف على البائعين الأعلى ترتيبًا', path: '/sellers-ranking', icon: 'chart' },
];

export default function ExploreScreen() {
  const { colors } = useAppTheme();

  return (
    <PageShell title="استكشف السوق">
      <Pressable
        accessibilityRole="search"
        accessibilityLabel="ابحث في السوق"
        onPress={() => pushOnce(toAppHref('/search'))}
        style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.surface, borderRadius: radius.control, padding: spacing.lg, ...elevation.sm }}
      >
        <AppIcon name="search" size={20} color={colors.muted} />
        <Text style={{ color: colors.muted, ...typography.body }}>ابحث عن إعلان أو منتج أو خدمة أو متجر…</Text>
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
        {items.map((item) => (
          <Pressable
            key={item.path}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityHint={item.description}
            onPress={() => pushOnce(toAppHref(item.path))}
            style={({ pressed }) => ({ width: '48.5%', backgroundColor: colors.surface, borderRadius: radius.card, padding: spacing.lg, gap: spacing.sm, alignItems: 'flex-start', opacity: pressed ? 0.85 : 1, ...elevation.md })}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
              <AppIcon name={item.icon} size={22} color={colors.brand} />
            </View>
            <Text style={{ color: colors.ink, ...typography.bodyStrong }}>{item.title}</Text>
            <Text numberOfLines={2} style={{ color: colors.muted, ...typography.caption }}>{item.description}</Text>
          </Pressable>
        ))}
      </View>
    </PageShell>
  );
}
