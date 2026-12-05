import type { UserRole } from './domain';

/** Unscoped fallback labels for legacy UI surfaces that do not know the entity domain. Prefer DOMAIN_STATUS_LABELS when the domain is known. */
export const GENERIC_STATUS_LABELS = {
  ACTIVE: 'نشط', PENDING: 'قيد الانتظار', OPEN: 'مفتوح', CLOSED: 'مغلق', EXPIRED: 'منتهي',
  COMPLETED: 'مكتمل', CANCELLED: 'ملغي', APPROVED: 'مقبول', REJECTED: 'مرفوض',
  IN_PROGRESS: 'قيد التنفيذ', ACCEPTED: 'مقبول', DISPUTED: 'قيد المراجعة', BLOCKED: 'محظور',
  PAUSED: 'متوقف مؤقتًا', DELETED: 'محذوف', REPORTED: 'تم الإبلاغ عنه', AVAILABLE: 'متاح',
  BUSY: 'مشغول', UNAVAILABLE: 'غير متاح', REMOVED: 'تمت الإزالة', SUSPENDED: 'موقوف',
  DRAFT: 'مسودة', PUBLISHED: 'منشور', ARCHIVED: 'مؤرشف', REQUIRES_ACTION: 'يتطلب إجراءً',
  CONFIRMED: 'مؤكد', RESCHEDULED: 'أعيدت جدولته',
} as const;

/** Domain-specific wording is shared; unknown future enum values stay explicit at call sites. */
export const DOMAIN_STATUS_LABELS = {
  role: {
    USER: 'مستخدم', MODERATOR: 'مشرف مساعد', ADMIN: 'مدير', SUPER_ADMIN: 'مدير أعلى',
    MANAGER: 'مدير', STAFF: 'موظف', EDITOR: 'محرر منتجات', OWNER: 'مالك', CUSTOMER: 'عميل', PROVIDER: 'مقدم خدمة',
  },
  ad: { ACTIVE: 'نشط', PENDING: 'قيد المراجعة', SOLD: 'تم البيع', EXPIRED: 'منتهي', REJECTED: 'مرفوض', SUSPENDED: 'موقوف', DELETED: 'محذوف' },
  adCondition: { NEW: 'جديد', USED: 'مستعمل', REFURBISHED: 'مجدّد' },
  product: { ACTIVE: 'نشط', DRAFT: 'مسودة', PENDING: 'قيد المراجعة', REJECTED: 'مرفوض', SUSPENDED: 'موقوف', IN_STOCK: 'متوفر', LIMITED: 'كمية محدودة', OUT_OF_STOCK: 'نفد المخزون', PAUSED: 'متوقف مؤقتًا', DELETED: 'محذوف' },
  order: { PENDING: 'بانتظار تأكيد المتجر', CONFIRMED: 'تم تأكيد الطلب', PROCESSING: 'قيد التجهيز', SHIPPED: 'تم الشحن', DELIVERED: 'تم التسليم', CANCELLED: 'ملغي' },
  serviceRequest: { PENDING: 'قيد الانتظار', ACCEPTED: 'مقبول', REJECTED: 'مرفوض', IN_PROGRESS: 'قيد التنفيذ', COMPLETED: 'مكتمل', CANCELLED: 'ملغى', EXPIRED: 'منتهي تلقائيًا', DISPUTED: 'قيد النزاع' },
  appointment: { SCHEDULED: 'محجوز', COMPLETED: 'مكتمل', CANCELLED: 'ملغى', NO_SHOW: 'لم يحضر' },
  request: { OPEN: 'مفتوح', ACCEPTED: 'مقبول', CANCELLED: 'ملغى', EXPIRED: 'منتهي' },
  requestType: { SERVICE: 'خدمة', PRODUCT: 'منتج', RENTAL: 'إيجار' },
  offer: { PENDING: 'قيد الانتظار', ACCEPTED: 'مقبول', DECLINED: 'مرفوض', WITHDRAWN: 'مسحوب' },
  installment: { PENDING: 'بانتظار الدفع', PAID: 'مدفوع', PARTIAL: 'مدفوع جزئيًا', OVERDUE: 'متأخر', CANCELLED: 'ملغى' },
  report: { PENDING: 'قيد المراجعة', RESOLVED: 'تم الحل', DISMISSED: 'تم الرفض' },
  reportTarget: { AD: 'إعلان', USER: 'مستخدم', STORE: 'متجر', PRODUCT: 'منتج', SERVICE_LISTING: 'خدمة', ads: 'الإعلان', users: 'المستخدم', stores: 'المتجر', products: 'المنتج', services: 'الخدمة' },
  reportReason: { SCAM: 'عملية احتيال', FAKE: 'محتوى وهمي أو مزيف', OFFENSIVE: 'محتوى مسيء', SPAM: 'رسائل مزعجة (سبام)' },
  reportTargetType: { AD: 'إعلان', USER: 'مستخدم', STORE: 'متجر', PRODUCT: 'منتج', SERVICE_LISTING: 'خدمة' },
  storeMemberRole: { MANAGER: 'مدير', STAFF: 'موظف', EDITOR: 'محرر منتجات' },
  serviceAvailability: { AVAILABLE: 'متاح', BUSY: 'مشغول', UNAVAILABLE: 'غير متاح' },
  serviceBusinessType: { INDIVIDUAL: 'فرد', SMALL_BUSINESS: 'شركة صغيرة' },
  serviceListing: { ACTIVE: 'نشط', PAUSED: 'متوقف مؤقتًا', DELETED: 'محذوف' },
  servicePricing: { FIXED: 'سعر ثابت', STARTING_FROM: 'يبدأ من', NEGOTIABLE: 'حسب الاتفاق' },
  serviceLocation: { AT_CUSTOMER: 'عند العميل', AT_PROVIDER: 'عند مقدم الخدمة', REMOTE: 'عن بُعد' },
  sellerVerification: { UNVERIFIED: 'غير موثق', PENDING: 'قيد المراجعة', VERIFIED: 'موثق', REJECTED: 'مرفوض' },
  storePlan: { FREE: 'مجاني', FEATURED: 'مميز' },
  productAvailability: { IN_STOCK: 'متوفر', LIMITED: 'كمية محدودة', OUT_OF_STOCK: 'نفد المخزون' },
  discountType: { PERCENTAGE: 'نسبة مئوية (%)', FIXED_AMOUNT: 'مبلغ ثابت' },
  returnReason: { DAMAGED: 'تالف', WRONG_ITEM: 'منتج غير صحيح', NOT_LIKED: 'غير مرغوب', LATE: 'تأخر', OTHER: 'أخرى' },
  storeMember: { ACTIVE: 'نشط', PENDING: 'بانتظار القبول', REMOVED: 'مزال' },
  store: { PENDING: 'قيد المراجعة', ACTIVE: 'نشط', BLOCKED: 'محظور' },
  promotion: { DRAFT: 'مسودة', SCHEDULED: 'مجدول', ACTIVE: 'نشط', EXPIRED: 'منتهي', CANCELLED: 'ملغي' },
  saleEntity: { PRODUCT: 'منتج', AD: 'إعلان', SERVICE: 'خدمة', FREE: 'عنصر مجاني' },
  salePayment: { PAID: 'مدفوع بالكامل', PARTIAL: 'مدفوع جزئيًا', UNPAID: 'غير مدفوع', OVERDUE: 'متأخر' },
  fraudSignal: {
    RAPID_POSTING: 'نشر متسارع', SUSPICIOUS_PRICE: 'سعر مشبوه', SUSPICIOUS_CONTACT_PATTERN: 'نمط تواصل مشبوه',
    SUSPICIOUS_KEYWORDS: 'كلمات مشبوهة', DUPLICATE_LISTING: 'إعلان مكرر',
    NEW_ACCOUNT_HIGH_ACTIVITY: 'حساب جديد بنشاط مرتفع', MANUAL_ADMIN_FLAG: 'علامة يدوية من الإدارة',
  },
  auditEvent: {
    REGISTER: 'تسجيل حساب جديد', LOGIN_SUCCESS: 'تسجيل دخول ناجح', LOGIN_FAILED: 'محاولة تسجيل دخول فاشلة',
    LOGOUT: 'تسجيل خروج', LOGOUT_ALL: 'تسجيل خروج من كل الأجهزة', TOKEN_REFRESHED: 'تجديد الجلسة',
    TOKEN_REUSE_DETECTED: 'اكتشاف إعادة استخدام رمز', SESSION_REVOKED: 'إلغاء جلسة', ACCOUNT_LOCKED: 'قفل الحساب',
    PASSWORD_CHANGED: 'تغيير كلمة المرور', ROLE_CHANGED: 'تغيير الدور', ACCOUNT_DISABLED: 'تعطيل الحساب',
    ADMIN_AD_FEATURED: 'تمييز إعلان (إدارة)', ADMIN_AD_PINNED: 'تثبيت إعلان (إدارة)', ADMIN_AD_DELETED: 'حذف إعلان (إدارة)',
    ADMIN_USER_STATUS_CHANGED: 'تغيير حالة مستخدم (إدارة)', ADMIN_SELLER_VERIFIED: 'توثيق بائع (إدارة)',
    ADMIN_SELLER_SUSPENDED: 'إيقاف بائع (إدارة)', ADMIN_STORE_STATUS_CHANGED: 'تغيير حالة متجر (إدارة)',
    ADMIN_STORE_PLAN_CHANGED: 'تغيير خطة متجر (إدارة)', ADMIN_STORE_TYPE_CHANGED: 'تغيير نوع متجر (إدارة)',
    OAUTH_LOGIN: 'تسجيل دخول عبر OAuth', EMAIL_VERIFIED: 'تأكيد البريد الإلكتروني',
    OAUTH_ACCOUNT_LINKED: 'ربط حساب OAuth', OAUTH_SIGNUP: 'تسجيل حساب عبر OAuth',
    ADMIN_FRAUD_SIGNAL_REVIEWED: 'مراجعة إشارة احتيال (إدارة)', ADMIN_FRAUD_MANUAL_FLAG: 'وضع علامة احتيال يدوية (إدارة)',
    ADMIN_SERVICE_BROADCAST_CANCELLED: 'إلغاء إشعار خدمة جماعي', ADMIN_DEVELOPER_TOOLS_CHANGED: 'تغيير أدوات المطور',
    ADMIN_HYPERDRIVE_PROBE_SETTINGS_CHANGED: 'تغيير إعدادات فحص Hyperdrive',
    ADMIN_OPEN_REQUEST_CANCELLED: 'إلغاء طلب مفتوح (إدارة)', STORE_MEMBER_INVITED: 'دعوة عضو متجر', STORE_MEMBER_REMOVED: 'إزالة عضو متجر',
  },
  paymentMethod: { CASH: 'نقدًا', CASH_ON_DELIVERY: 'نقدًا عند الاستلام', CARD: 'بطاقة', BANK_TRANSFER: 'تحويل بنكي', WALLET: 'محفظة إلكترونية', JAWWAL_PAY: 'جوال باي', BANK_PALESTINE: 'بنك فلسطين', PALPAY: 'بال باي', OTHER: 'أخرى' },
} as const satisfies Record<string, Record<string, string>>;

export type StatusLabelDomain = keyof typeof DOMAIN_STATUS_LABELS;
export function domainStatusLabel(
  domain: StatusLabelDomain,
  value: string | null | undefined,
  fallback = 'غير محدد',
): string {
  if (!value) return fallback;
  return DOMAIN_STATUS_LABELS[domain][value as keyof (typeof DOMAIN_STATUS_LABELS)[typeof domain]] ?? fallback;
}

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  USER: DOMAIN_STATUS_LABELS.role.USER,
  MODERATOR: DOMAIN_STATUS_LABELS.role.MODERATOR,
  ADMIN: DOMAIN_STATUS_LABELS.role.ADMIN,
  SUPER_ADMIN: DOMAIN_STATUS_LABELS.role.SUPER_ADMIN,
};
