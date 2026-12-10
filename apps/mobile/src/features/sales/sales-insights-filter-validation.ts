function validDate(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function salesInsightsFilterError(from: string, to: string) {
  if (!validDate(from) || !validDate(to) || (from && to && from > to)) {
    return 'أدخل تاريخًا صحيحًا، وتأكد أن تاريخ البداية لا يتجاوز تاريخ النهاية.';
  }
  return '';
}
