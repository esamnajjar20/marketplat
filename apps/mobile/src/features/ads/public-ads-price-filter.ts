import { normalizeNumericInput } from '../../lib/normalize-numeric-input';

export function parsePublicAdsPrice(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const normalized = normalizeNumericInput(value);
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return NaN;
  return Number(normalized);
}
