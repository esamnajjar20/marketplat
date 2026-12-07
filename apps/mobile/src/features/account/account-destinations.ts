import type { NavigationCapabilities } from '@/lib/navigation-policy';

/** وجهات شاشة الحساب وقواعد ظهورها (مفصولة عن app/account.tsx). */
export type Destination = { title: string; description: string; path: string };
export type DestinationGroup = { title: string; subtitle: string; items: Destination[] };

/** اختصارات سريعة — شبكة في أعلى الحساب */
export const QUICK_ACTIONS: { title: string; path: string; icon: string }[] = [
  { title: 'الرسائل', path: '/messages', icon: 'messages' },
  { title: 'الإشعارات', path: '/notifications', icon: 'notification' },
  { title: 'إعلاناتي', path: '/my-ads', icon: 'ads' },
  { title: 'مفضلتي', path: '/favorites', icon: 'favorite' },
  { title: 'مبيعاتي', path: '/my-sales', icon: 'orders' },
  { title: 'طلباتي', path: '/orders', icon: 'orders' },
];

/** وجهات أساسية تظهر دائمًا دون طي */
export const ESSENTIALS: Destination[] = [
  { title: 'الملف الشخصي', description: 'بياناتك وصورتك ورقم الهاتف', path: '/profile' },
  { title: 'الإعدادات', description: 'التفضيلات والإشعارات والأمان', path: '/settings' },
  { title: 'النشاط', description: 'مراجعة نشاط حسابك', path: '/activity' },
  { title: 'المتابَعون', description: 'الحسابات والمتاجر التي تتابعها', path: '/following' },
];

export const groups: DestinationGroup[] = [
  {
    title: 'المبيعات والعملاء',
    subtitle: 'البيع والتحصيل ومتابعة الطلبات',
    items: [
      { title: 'العملاء', description: 'إدارة بيانات العملاء وسجل تعاملاتهم', path: '/customers' },
      { title: 'الديون والمبالغ المستحقة', description: 'متابعة المبالغ المفتوحة والتحصيل', path: '/debts' },
      { title: 'الأقساط', description: 'متابعة جداول الأقساط والتحصيلات', path: '/installments' },
    ],
  },
  {
    title: 'ملفي ونشاطي',
    subtitle: 'بياناتك والمحتوى الذي تتابعه',
    items: [
      { title: 'مخصّص لك', description: 'اكتشف محتوى مقترحًا وفق اهتماماتك', path: '/for-you' },
      { title: 'المحفوظات المحلية للدفع', description: 'جهات الدفع على هذا الجهاز', path: '/saved-payments' },
      { title: 'عمليات البحث المحفوظة', description: 'عمليات البحث التي احتفظت بها', path: '/saved-searches' },
      { title: 'المتاجر التي أتابعها', description: 'آخر تحديثات المتاجر المتابَعة', path: '/followed-stores' },
    ],
  },
  {
    title: 'إدارة المتجر والخدمات',
    subtitle: 'الأدوات التجارية عند البيع',
    items: [
      { title: 'ملف البائع', description: 'إنشاء ملف البائع أو تحديث بياناته', path: '/seller-profile' },
      { title: 'لوحة البائع', description: 'ملخص حالة نشاط البيع والمهام', path: '/seller-dashboard' },
      { title: 'متاجري', description: 'المتاجر التي تملكها أو تعمل ضمن فريقها', path: '/my-stores' },
      { title: 'متجري', description: 'إدارة بيانات المتجر المملوك لك', path: '/my-store' },
      { title: 'منتجاتي', description: 'إدارة المنتجات والأسعار والمخزون', path: '/my-products' },
      { title: 'خدماتي', description: 'إدارة الخدمات التي تعرضها', path: '/my-services' },
      { title: 'الطلبات التي نشرتها', description: 'متابعة طلباتك والعروض الواردة', path: '/my-requests' },
      { title: 'العروض التي قدمتها', description: 'متابعة عروضك على طلبات الآخرين', path: '/my-offers' },
      { title: 'المواعيد', description: 'مواعيد الخدمات والحجوزات', path: '/appointments' },
      { title: 'ملف مقدم الخدمة', description: 'إدارة بيانات نشاط الخدمات', path: '/service-provider-profile' },
      { title: 'إحصاءات المتجر', description: 'الزيارات والمتابعون وأداء المنتجات', path: '/my-store-analytics' },
    ],
  },
  {
    title: 'الخصوصية والأمان',
    subtitle: 'إدارة الجهاز والحظر والبلاغات',
    items: [
      { title: 'المستخدمون المحظورون', description: 'مراجعة قائمة الحظر', path: '/blocked-users' },
      { title: 'بلاغاتي', description: 'متابعة البلاغات التي أرسلتها', path: '/my-reports' },
      { title: 'التخزين والبيانات المحلية', description: 'المساحة والملفات المحفوظة على الجهاز', path: '/storage' },
    ],
  },
];

export function canShowStoreItem(
  item: Destination,
  user: unknown,
  capabilities: NavigationCapabilities,
  hasOwnedStore: boolean,
  canManageProducts: boolean,
): boolean {
  if (!user) return false;
  switch (item.path) {
    case '/seller-profile':
    case '/service-provider-profile':
      // Setup/edit routes remain available to authenticated users.
      return true;
    case '/seller-dashboard':
      return capabilities.sellerWorkspace;
    case '/my-stores':
      return capabilities.storeMembership;
    case '/my-store':
    case '/my-store-analytics':
      return hasOwnedStore;
    case '/my-products':
      return canManageProducts;
    case '/appointments':
    case '/my-services':
      return capabilities.serviceProvider;
    default:
      return true;
  }
}
