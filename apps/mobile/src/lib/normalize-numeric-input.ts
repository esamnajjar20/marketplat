/** Normalize Arabic/Persian digits and decimal separators into an ASCII form.
 * A comma between digit groups of exactly three ("1,500", "1,234,567") is a
 * thousands separator and is dropped; any other comma is a decimal separator. */
export function normalizeNumericInput(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/(?<![\d.,،٫])([1-9]\d{0,2}(?:[,،]\d{3})+)(?![\d,،])/g, (group) => group.replace(/[,،]/g, ''))
    .replace(/[٫،,]/g, '.')
    .replace(/٬/g, '')
    .replace(/[\s\u00a0\u200e\u200f]/g, '');
}
