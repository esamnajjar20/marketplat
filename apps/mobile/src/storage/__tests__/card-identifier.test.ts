import { describe, expect, it } from 'vitest';
import { normalizeCardIdentifier } from '@/storage/card-identifier';

describe('normalizeCardIdentifier', () => {
  it('keeps only the last 4 digits of a card-like number', () => {
    expect(normalizeCardIdentifier('4111 1111 1111 1234')).toBe('••••1234');
    expect(normalizeCardIdentifier('4111-1111-1111-1234')).toBe('••••1234');
    expect(normalizeCardIdentifier('4111111111111234')).toBe('••••1234');
  });
  it('folds Arabic-Indic digits before deciding', () => {
    expect(normalizeCardIdentifier('٤١١١١١١١١١١١١٢٣٤')).toBe('••••1234');
  });
  it('leaves user names and short ids unchanged', () => {
    expect(normalizeCardIdentifier('  esam_shop ')).toBe('esam_shop');
    expect(normalizeCardIdentifier('12345678')).toBe('12345678');
  });
  it('is idempotent on an already masked value', () => {
    expect(normalizeCardIdentifier('••••1234')).toBe('••••1234');
  });
});
