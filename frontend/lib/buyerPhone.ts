/**
 * Loose phone check for the optional buyer phone on sales/POS.
 * Accepts blank, or 7-15 digits with an optional leading +, spaces, dashes
 * and parentheses. Rejects letters ("abc"). The server stays authoritative.
 */
export function isValidBuyerPhone(value: string): boolean {
  const text = value.trim();
  if (!text) return true;
  if (!/^\+?[0-9\s\-()]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export const BUYER_PHONE_ERROR = 'رقم الجوال غير صالح (أرقام فقط، 7 إلى 15 رقمًا)';
