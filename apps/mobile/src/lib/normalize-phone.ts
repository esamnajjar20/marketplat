/** Convert Arabic-Indic and Eastern Arabic-Indic digits without altering phone punctuation. */
export function normalizePhoneDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

/** Phone field input: Arabic digits to Latin, then drop spaces, dashes and parentheses only. Digits and + stay as typed. */
export function normalizePhoneInput(value: string): string {
  return normalizePhoneDigits(value).replace(/[\s\-()]/g, '');
}
