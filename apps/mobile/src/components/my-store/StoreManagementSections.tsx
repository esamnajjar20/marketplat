import type { Href } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { SectionHeader } from '@/components/ui';
import { SettingsGroup, SettingsRow } from '@/features/settings/SettingsGroup';
import { pushOnce } from '@/lib/navigation';
import { categoryTones, radius, spacing } from '@/theme/tokens';

type StoreTool = { route: Href; icon: GlyphName; title: string; description: string; tone: string };
const groups: { title: string; tools: StoreTool[] }[] = [
  { title: 'المنتجات والطلبات', tools: [
    { route: '/my-products', icon: 'product', title: 'منتجاتي', description: 'إضافة المنتجات وتعديل المخزون والأسعار', tone: 'electronics' },
    { route: '/seller-orders', icon: 'orders', title: 'طلبات متجري', description: 'مراجعة طلبات الشراء وتحديث حالاتها', tone: 'phones' },
    { route: '/my-sales', icon: 'wallet', title: 'مبيعاتي', description: 'سجل المبيعات والإيرادات والمدفوعات المستحقة', tone: 'furniture' },
  ] },
  { title: 'تنظيم المتجر ونموّه', tools: [
    { route: '/store-collections', icon: 'clipboard', title: 'مجموعات المنتجات', description: 'تنظيم المنتجات في مجموعات يراها الزوار', tone: 'books-education' },
    { route: '/store-promotions', icon: 'megaphone', title: 'العروض الترويجية', description: 'إنشاء الخصومات وإدارة العروض', tone: 'fashion' },
    { route: '/my-store-analytics', icon: 'chart', title: 'إحصاءات المتجر', description: 'الزيارات والمتابعون والمنتجات', tone: 'vehicles' },
  ] },
  { title: 'تشغيل المتجر', tools: [
    { route: '/store-team', icon: 'following', title: 'فريق المتجر', description: 'دعوة الأعضاء وإدارة الصلاحيات', tone: 'sports-hobbies' },
    { route: '/store-hours', icon: 'time', title: 'ساعات العمل', description: 'تحديد ساعات الفتح والإغلاق لكل يوم', tone: 'real-estate' },
  ] },
];
const membership: StoreTool[] = [
  { route: '/my-stores', icon: 'store', title: 'المتاجر التي أعمل بها', description: 'افتح المتاجر التي لديك عضوية نشطة فيها', tone: 'electronics' },
  { route: '/store-invites', icon: 'following', title: 'دعوات المتاجر', description: 'راجع الدعوات المرسلة إلى حسابك', tone: 'fashion' },
];

export function StoreManagementSections({ hasStore }: { hasStore: boolean }) {
  return (hasStore ? groups : [{ title: 'العمل ضمن فريق متجر', tools: membership }]).map(({ title, tools }) => (
    <View key={title} style={styles.group}>
      <SectionHeader title={title} />
      <SettingsGroup>{tools.map((tool) => {
        const tone = categoryTones[tool.tone] ?? categoryTones.fallback;
        return <SettingsRow key={String(tool.route)} title={tool.title} description={tool.description}
          glyph={<View style={[styles.tile, { backgroundColor: tone.bg }]}><AppIcon name={tool.icon} size={21} color={tone.fg} /></View>}
          onPress={() => pushOnce(tool.route)} />;
      })}</SettingsGroup>
    </View>
  ));
}

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
  tile: { width: 52, height: 52, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
});
