import { formatMoney } from './formatters';

/** التسمية المعروضة عندما لا يحدد الإعلان سعرًا رقميًا موجبًا. */
export const CONTACT_PRICE_LABEL = 'السعر عند التواصل';

/**
 * تسمية سعر الإعلان الموحّدة بين قائمة الإعلانات وشاشة التفاصيل:
 * القيم الفارغة أو غير الرقمية أو غير الموجبة (0 أو أقل) تعني «السعر عند التواصل»،
 * تمامًا كما تعرضها بطاقة الإعلان في القائمة، حتى لا تظهر «0» في صفحة التفاصيل.
 */
export function adPriceLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return CONTACT_PRICE_LABEL;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? formatMoney(amount) : CONTACT_PRICE_LABEL;
}
