export function providerServicePrice(
  value: number | string | null | undefined,
  type: string | undefined,
  formatMoney: (amount: number) => string,
): string {
  if (type === 'NEGOTIABLE' || value == null) return 'السعر عند التواصل';
  if (typeof value === 'string' && !value.trim()) return 'السعر عند التواصل';
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return 'السعر غير متاح';
  const formatted = formatMoney(amount);
  return type === 'STARTING_FROM' ? `يبدأ من ${formatted}` : formatted;
}
