/**
 * المتبقي من قسط، مقرّبًا إلى أقرب 0.01 ولا يقل عن صفر.
 * فروق النقطة العائمة (مثل 0.2 - 0.0000000000000000x) كانت تظهر في حقل
 * المبلغ المعبّأ مسبقًا كسلسلة طويلة من الفواصل، وكان الحساب في شاشة
 * الأقساط مكررًا بنسختين مختلفتين (تقريب عند التحصيل فقط).
 */
export function installmentRemaining(amount: unknown, paidAmount: unknown): number {
  const raw = (Number(amount) || 0) - (Number(paidAmount) || 0);
  return Math.max(0, Math.round(raw * 100) / 100);
}
