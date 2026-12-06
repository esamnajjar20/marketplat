/**
 * Unit tests for store payment method helpers.
 * Place under: frontend/__tests__/lib/storePaymentMethods.test.ts
 * Run: npx vitest run __tests__/lib/storePaymentMethods.test.ts
 */

import { describe, it, expect } from 'vitest';
import {
  PRESET_PAYMENT_KINDS,
  PAYMENT_KIND_STYLE,
  supportsUssd,
  presetLabel,
  newPaymentMethodId,
  normalizePaymentMethods,
  toLocalPayMethod,
} from '@/lib/storePaymentMethods';

describe('PRESET_PAYMENT_KINDS', () => {
  it('offers jawwal, palpay and bank presets', () => {
    expect(PRESET_PAYMENT_KINDS.map((p) => p.kind)).toEqual(['jawwal', 'palpay', 'bank']);
  });

  it('enables USSD only for the wallets', () => {
    expect(PRESET_PAYMENT_KINDS.find((p) => p.kind === 'jawwal')?.supportsUssd).toBe(true);
    expect(PRESET_PAYMENT_KINDS.find((p) => p.kind === 'palpay')?.supportsUssd).toBe(true);
    expect(PRESET_PAYMENT_KINDS.find((p) => p.kind === 'bank')?.supportsUssd).toBe(false);
  });
});

describe('supportsUssd / presetLabel', () => {
  it('supports USSD for jawwal and palpay only', () => {
    expect(supportsUssd('jawwal')).toBe(true);
    expect(supportsUssd('palpay')).toBe(true);
    expect(supportsUssd('bank')).toBe(false);
    expect(supportsUssd('custom')).toBe(false);
  });

  it('returns Arabic preset labels with a fallback', () => {
    expect(presetLabel('jawwal')).toBe('جوال بي');
    expect(presetLabel('palpay')).toBe('بال بي');
    expect(presetLabel('bank')).toBe('بنك فلسطين');
  });
});

describe('PAYMENT_KIND_STYLE', () => {
  it('has a style for every kind', () => {
    for (const kind of ['jawwal', 'palpay', 'bank', 'custom'] as const) {
      expect(PAYMENT_KIND_STYLE[kind].chip).toBeTruthy();
      expect(PAYMENT_KIND_STYLE[kind].dot).toBeTruthy();
    }
  });
});

describe('newPaymentMethodId', () => {
  it('generates unique non-empty ids', () => {
    const a = newPaymentMethodId();
    const b = newPaymentMethodId();
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

describe('normalizePaymentMethods', () => {
  it('returns [] for non-arrays', () => {
    expect(normalizePaymentMethods(null)).toEqual([]);
    expect(normalizePaymentMethods('x')).toEqual([]);
    expect(normalizePaymentMethods({})).toEqual([]);
  });

  it('drops entries with an unknown kind or empty account number', () => {
    const out = normalizePaymentMethods([
      { kind: 'crypto', accountNumber: '123' },
      { kind: 'jawwal', accountNumber: '  ' },
      { kind: 'jawwal', accountNumber: '0599123456' },
      null,
      'junk',
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].accountNumber).toBe('0599123456');
  });

  it('fills label and accountName defaults per kind', () => {
    const [jawwal] = normalizePaymentMethods([{ kind: 'jawwal', accountNumber: '0599' }]);
    expect(jawwal.label).toBe('جوال بي');
    expect(jawwal.accountName).toBe('جوال بي');
    const [custom] = normalizePaymentMethods([{ kind: 'custom', accountNumber: 'x' }]);
    expect(custom.label).toBe('طريقة دفع');
  });

  it('keeps provided label/accountName and assigns an id when missing', () => {
    const [m] = normalizePaymentMethods([
      { kind: 'bank', accountNumber: '1234', label: 'حسابي', accountName: 'أحمد' },
    ]);
    expect(m.label).toBe('حسابي');
    expect(m.accountName).toBe('أحمد');
    expect(m.id).toBeTruthy();
  });
});

describe('toLocalPayMethod', () => {
  it('maps kinds to storage buckets', () => {
    expect(toLocalPayMethod('palpay')).toBe('palpay');
    expect(toLocalPayMethod('bank')).toBe('bank');
    expect(toLocalPayMethod('jawwal')).toBe('jawwal');
    expect(toLocalPayMethod('custom')).toBe('jawwal');
  });
});
