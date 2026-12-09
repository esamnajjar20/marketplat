/** منطق ساعات العمل الأسبوعية المشترك بين المتجر ومقدم الخدمة. */
export type Day = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
export type Schedule = { open: string; close: string } | null;
export type WeeklyHours = Record<Day, Schedule>;

export const WEEK_DAYS: ReadonlyArray<{ key: Day; label: string }> = [
  { key: 'sun', label: 'الأحد' },
  { key: 'mon', label: 'الاثنين' },
  { key: 'tue', label: 'الثلاثاء' },
  { key: 'wed', label: 'الأربعاء' },
  { key: 'thu', label: 'الخميس' },
  { key: 'fri', label: 'الجمعة' },
  { key: 'sat', label: 'السبت' },
];

export const DEFAULT_OPEN = '09:00';
export const DEFAULT_CLOSE = '17:00';
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const emptyWeeklyHours = (): WeeklyHours => ({
  sun: null, mon: null, tue: null, wed: null, thu: null, fri: null, sat: null,
});

/** يدمج بيانات الخادم (قد تكون ناقصة أو null) فوق أسبوع فارغ. */
export function normalizeWeeklyHours(raw: unknown): WeeklyHours {
  const base = emptyWeeklyHours();
  if (!raw || typeof raw !== 'object') return base;
  for (const { key } of WEEK_DAYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value && typeof value === 'object') {
      const { open, close } = value as { open?: unknown; close?: unknown };
      if (typeof open === 'string' && typeof close === 'string') base[key] = { open, close };
    }
  }
  return base;
}

export function setDayTime(hours: WeeklyHours, day: Day, field: 'open' | 'close', value: string): WeeklyHours {
  const current = hours[day];
  return {
    ...hours,
    [day]: current
      ? { ...current, [field]: value }
      : { open: field === 'open' ? value : DEFAULT_OPEN, close: field === 'close' ? value : DEFAULT_CLOSE },
  };
}

export function toggleDay(hours: WeeklyHours, day: Day): WeeklyHours {
  return { ...hours, [day]: hours[day] ? null : { open: DEFAULT_OPEN, close: DEFAULT_CLOSE } };
}

const DIGIT_MAP: Record<string, string> = {};
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((d, i) => { DIGIT_MAP[d] = String(i); });
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((d, i) => { DIGIT_MAP[d] = String(i); });

/**
 * تطبيع مُدخل الوقت فقط: أرقام عربية/فارسية إلى لاتينية، إزالة المسافات، "9:00" إلى "09:00"،
 * و"2200" (أربعة أرقام بلا فاصل) إلى "22:00". لا يتحقق من المدى؛ يبقى التحقق على TIME_PATTERN.
 * يعيد النص كما هو إن لم يطابق أي صيغة معروفة.
 */
export function normalizeTimeInput(raw: string): string {
  const latin = raw.replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] ?? d).replace(/[\s\u200e\u200f\u061c]/g, '').replace(/[:：٫]/g, ':');
  const colon = latin.match(/^(\d{1,2}):(\d{2})$/);
  if (colon) return `${colon[1].padStart(2, '0')}:${colon[2]}`;
  const compact = latin.match(/^(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}:${compact[2]}`;
  return latin;
}

/** يطبّع أوقات كل الأيام المفتوحة؛ المُخرج بنفس الشكل، وللقيم غير الصالحة يبقى فشل validateWeeklyHours. */
export function canonicalizeWeeklyHours(hours: WeeklyHours): WeeklyHours {
  const next = { ...hours };
  for (const { key } of WEEK_DAYS) {
    const v = hours[key];
    if (v) next[key] = { open: normalizeTimeInput(v.open), close: normalizeTimeInput(v.close) };
  }
  return next;
}

/** يعيد رسالة الخطأ العربية الموحدة، أو null إذا كانت الساعات صحيحة. */
export function validateWeeklyHours(hours: WeeklyHours): string | null {
  for (const { key, label } of WEEK_DAYS) {
    const value = hours[key];
    if (value && (!TIME_PATTERN.test(value.open) || !TIME_PATTERN.test(value.close) || value.close === value.open)) {
      return `تحقق من وقت الفتح والإغلاق ليوم ${label} (الصيغة المقبولة HH:mm مثل 09:00 أو 22:30)، ويجب ألا يتطابق وقتا الفتح والإغلاق. يمكن أن يمتد الإغلاق إلى اليوم التالي.`;
    }
  }
  return null;
}
