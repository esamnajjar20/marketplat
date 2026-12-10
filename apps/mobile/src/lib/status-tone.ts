import type { LabelDomain } from './status-labels';
import type { ColorPalette } from '@/theme/tokens';

/**
 * نبرة لونية دلالية موحّدة لحالات الكيانات — توأم domainLabel في status-labels.
 * قبل هذا الملف كانت كل شاشة تلوّن الحالة بنبرة brand مهما كانت، فلا يميّز
 * المستخدم «مقبول» من «ملغي» من «منتهي». القاعدة: success للحالات النهائية
 * الإيجابية، danger للإلغاء/الرفض/الإيقاف، accent للتنبيه القابل للمعالجة،
 * brand للحالات الجارية الفعّالة، وmuted لكل ما هو خامل أو غير معروف.
 *
 * النبرات تطابق نوع tone في مكوّن Badge. عند الاستخدام مع AppText (لا يدعم
 * accent) استخدمها فقط مع نطاقات لا تُعيد accent (مثل request/offer/appointment/
 * store/order)، أو حوّل accent إلى warning Fact كما في صفحة المنتج.
 */
export type StatusTone = 'brand' | 'success' | 'danger' | 'muted' | 'accent';

const POSITIVE_FINAL = new Set(['COMPLETED', 'DELIVERED', 'PAID', 'RESOLVED', 'VERIFIED', 'SOLD']);
const NEGATIVE = new Set([
  'CANCELLED', 'REJECTED', 'DECLINED', 'SUSPENDED', 'BLOCKED', 'DELETED',
  'NO_SHOW', 'OUT_OF_STOCK', 'OVERDUE', 'REMOVED', 'UNPAID',
]);
const ATTENTION = new Set(['PENDING', 'LIMITED', 'PARTIAL', 'BUSY', 'DISPUTED', 'REQUIRES_ACTION']);
const ACTIVE_CURRENT = new Set(['ACTIVE', 'OPEN', 'IN_STOCK', 'AVAILABLE', 'IN_PROGRESS', 'CONFIRMED', 'SHIPPED', 'SCHEDULED']);

/** نطاقات تُعتبر فيها الحالة «جارية» بلون العلامة بدل النجاح (حجز مستقبلي، طلب مفتوح). */
const BRAND_ACTIVE_DOMAINS = new Set<LabelDomain | string>(['request', 'appointment', 'promotion']);

export function statusTone(domain: LabelDomain, status: string | null | undefined): StatusTone {
  if (!status) return 'muted';
  const key = status.toUpperCase();
  if (POSITIVE_FINAL.has(key)) return 'success';
  if (NEGATIVE.has(key)) return 'danger';
  if (ATTENTION.has(key)) return key === 'PENDING' ? 'muted' : 'accent';
  if (key === 'ACCEPTED') return 'success';
  if (ACTIVE_CURRENT.has(key)) {
    // SCHEDULED: موعد مستقبلي فعّال في نطاق المواعيد، مسودة مجدولة في العروض.
    if (key === 'SCHEDULED') return domain === 'appointment' ? 'brand' : 'muted';
    if (key === 'IN_STOCK') return 'muted'; // متوفر = الحالة الاعتيادية، لا تستحق تلوينًا (يتوافق مع صفحتي المنتج والمروّج)
    if (key === 'IN_PROGRESS' || key === 'CONFIRMED' || key === 'SHIPPED') return 'brand';
    if (key === 'AVAILABLE') return 'success';
    return BRAND_ACTIVE_DOMAINS.has(domain) ? 'brand' : 'success';
  }
  // EXPIRED / WITHDRAWN / DISMISSED / DRAFT / PAUSED / ARCHIVED / UNVERIFIED وغيرها: خامل.
  return 'muted';
}

/** لون النبرة من لوحة الثيم الحالية — للشاشات التي ترسم نصًا/أيقونة بلون الحالة خارج Badge وAppText. */
export function statusToneColor(colors: ColorPalette, tone: StatusTone): string {
  switch (tone) {
    case 'success': return colors.success;
    case 'danger': return colors.danger;
    case 'accent': return colors.accent;
    case 'brand': return colors.brand;
    default: return colors.muted;
  }
}

/** نبرة آمنة لـ AppText (لا يدعم accent): يُحوَّل accent إلى danger لأنه تحذير يستوجب لونًا بارزًا في النص. */
export type StatusTextTone = 'brand' | 'success' | 'danger' | 'muted';
export function statusTextTone(domain: LabelDomain, status: string | null | undefined): StatusTextTone {
  const tone = statusTone(domain, status);
  return tone === 'accent' ? 'danger' : tone;
}
