import { formatDate, type DateFormatKind } from '@/lib/formatters';

export type SafeDateStyle = DateFormatKind;

/** Compatibility wrapper; all date rendering now uses the shared locale policy. */
export function formatSafeDate(value: string | number | Date | null | undefined, style: SafeDateStyle = 'date', fallback = 'التاريخ غير متاح'): string {
  const formatted = formatDate(value, style);
  return formatted === '—' ? fallback : formatted;
}

type RelativeDivision = { amount: number; unit: Intl.RelativeTimeFormatUnit };

const RELATIVE_DIVISIONS: RelativeDivision[] = [
  { amount: 60, unit: 'second' },
  { amount: 60, unit: 'minute' },
  { amount: 24, unit: 'hour' },
  { amount: 7, unit: 'day' },
  { amount: 4.34524, unit: 'week' },
  { amount: 12, unit: 'month' },
  { amount: Number.POSITIVE_INFINITY, unit: 'year' },
];

/** وقت نسبي بالعربية («قبل 5 دقائق»، «أمس») — يقع على التاريخ الكامل عند أي فشل أو غياب Intl. */
export function formatRelativeTime(value: string | number | Date | null | undefined, fallback = 'التاريخ غير متاح'): string {
  try {
    const date = value instanceof Date ? value : new Date(value as string | number);
    if (!value || !Number.isFinite(date.getTime())) return fallback;
    let duration = (date.getTime() - Date.now()) / 1000;
    const formatter = new Intl.RelativeTimeFormat('ar', { numeric: 'auto' });
    for (const division of RELATIVE_DIVISIONS) {
      if (Math.abs(duration) < division.amount) {
        return formatter.format(Math.round(duration), division.unit);
      }
      duration /= division.amount;
    }
    return fallback;
  } catch {
    return formatSafeDate(value, 'dateTime', fallback);
  }
}
