/**
 * Saved net-card identifiers must never keep a full card number on the device.
 * A value that looks like a card number (12-19 digits once spaces, dashes and
 * Arabic-Indic digits are normalized) is reduced to its last 4 digits. Anything
 * else (a user name, a short account id) is stored unchanged.
 */
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';

function foldDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (ch) => {
    const a = ARABIC_INDIC.indexOf(ch);
    return String(a >= 0 ? a : PERSIAN.indexOf(ch));
  });
}

export const MASKED_PREFIX = '••••';

export function normalizeCardIdentifier(input: string): string {
  const trimmed = input.trim();
  const compact = foldDigits(trimmed).replace(/[\s-]/g, '');
  if (/^\d{12,19}$/.test(compact)) return `${MASKED_PREFIX}${compact.slice(-4)}`;
  return trimmed;
}
