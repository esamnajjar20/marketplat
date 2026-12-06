/**
 * __tests__/unit/lib/arabicNormalize.test.ts
 * Client parity with the backend's arabic_normalize() SQL function:
 * alef/yeh folding, tatweel + tashkeel stripping, and the deliberate
 * non-folds (ta marbuta, Arabic-Indic digits).
 */
import { describe, it, expect } from 'vitest';
import { arabicNormalize } from '@/lib/arabicNormalize';

describe('arabicNormalize', () => {
  it('returns an empty string for null, undefined and empty input', () => {
    expect(arabicNormalize(null)).toBe('');
    expect(arabicNormalize(undefined)).toBe('');
    expect(arabicNormalize('')).toBe('');
  });

  it('folds every alef variant to bare alef', () => {
    expect(arabicNormalize('أحمد')).toBe('احمد');
    expect(arabicNormalize('إعلان')).toBe('اعلان');
    expect(arabicNormalize('آيفون')).toBe('ايفون');
    expect(arabicNormalize('ٱلله')).toBe('الله');
  });

  it('folds alef maksura to yeh so سياره matches سيارة-variants of the same word', () => {
    expect(arabicNormalize('على')).toBe('علي');
    expect(arabicNormalize('مستشفى')).toBe('مستشفي');
  });

  it('strips tatweel', () => {
    expect(arabicNormalize('سيـــارة')).toBe('سيارة');
  });

  it('strips the tashkeel marks', () => {
    expect(arabicNormalize('سَيَّارَةٌ')).toBe('سيارة');
    expect(arabicNormalize('مُحَمَّد')).toBe('محمد');
  });

  it('does NOT fold ta marbuta to ha (deliberate parity with the SQL function)', () => {
    expect(arabicNormalize('سيارة')).toBe('سيارة');
    expect(arabicNormalize('سياره')).toBe('سياره');
    expect(arabicNormalize('سيارة')).not.toBe(arabicNormalize('سياره'));
  });

  it('does NOT convert Arabic-Indic digits (the server does not either)', () => {
    expect(arabicNormalize('٣٥٠')).toBe('٣٥٠');
    expect(arabicNormalize('٣٥٠')).not.toBe('350');
  });

  it('lowercases Latin text by default', () => {
    expect(arabicNormalize('iPhone 15')).toBe('iphone 15');
  });

  it('keeps case when lowercase:false is set (display persistence)', () => {
    expect(arabicNormalize('iPhone أحمد', { lowercase: false })).toBe('iPhone احمد');
  });

  it('handles mixed content in one pass', () => {
    expect(arabicNormalize('  آيفون ١٣ مُستعمل  ')).toBe('  ايفون ١٣ مستعمل  ');
  });
});
