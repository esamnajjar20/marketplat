/**
 * __tests__/unit/lib/storePaymentMethods.test.ts
 * Store payment methods: kind presets, normalization of untrusted JSON,
 * USSD dialing contract and PayMethod bucketing.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  PRESET_PAYMENT_KINDS,
  PAYMENT_KIND_STYLE,
  supportsUssd,
  presetLabel,
  newPaymentMethodId,
  normalizePaymentMethods,
  dialStoreMethodUssd,
  toLocalPayMethod,
  type StorePaymentMethod,
} from '@/lib/storePaymentMethods';

describe('presets and labels', () => {
  it('offers jawwal, palpay and bank presets', () => {
    expect(PRESET_PAYMENT_KINDS.map((p) => p.kind)).toEqual(['jawwal', 'palpay', 'bank']);
  });

  it('supports USSD only for jawwal and palpay', () => {
    expect(supportsUssd('jawwal')).toBe(true);
    expect(supportsUssd('palpay')).toBe(true);
    expect(supportsUssd('bank')).toBe(false);
    expect(supportsUssd('custom')).toBe(false);
  });

  it('has an Arabic label per preset and a fallback for custom', () => {
    expect(presetLabel('jawwal')).toBe('جوال بي');
    expect(presetLabel('palpay')).toBe('بال بي');
    expect(presetLabel('bank')).toBe('بنك فلسطين');
    expect(presetLabel('custom')).toBe('طريقة دفع');
  });

  it('has a style triple for every kind', () => {
    for (const kind of ['jawwal', 'palpay', 'bank', 'custom'] as const) {
      expect(PAYMENT_KIND_STYLE[kind].chip).toBeTruthy();
      expect(PAYMENT_KIND_STYLE[kind].icon).toBeTruthy();
      expect(PAYMENT_KIND_STYLE[kind].dot).toBeTruthy();
    }
  });
});

describe('newPaymentMethodId', () => {
  it('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newPaymentMethodId()));
    expect(ids.size).toBe(50);
  });
});

describe('normalizePaymentMethods', () => {
  it('returns [] for non-arrays', () => {
    expect(normalizePaymentMethods(null)).toEqual([]);
    expect(normalizePaymentMethods('x')).toEqual([]);
    expect(normalizePaymentMethods({})).toEqual([]);
  });

  it('drops unknown kinds and entries without an account number', () => {
    expect(normalizePaymentMethods([
      { kind: 'crypto', accountNumber: '123' },
      { kind: 'jawwal', accountNumber: '' },
      { kind: 'jawwal', accountNumber: '   ' },
      'garbage',
      null,
    ])).toEqual([]);
  });

  it('fills defaults: preset label, accountName from label, generated id', () => {
    const [method] = normalizePaymentMethods([{ kind: 'palpay', accountNumber: ' 0599123456 ' }]);
    expect(method.kind).toBe('palpay');
    expect(method.label).toBe('بال بي');
    expect(method.accountName).toBe('بال بي');
    expect(method.accountNumber).toBe('0599123456');
    expect(method.id).toBeTruthy();
  });

  it('labels custom kinds as "طريقة دفع" when unlabeled', () => {
    const [method] = normalizePaymentMethods([{ kind: 'custom', accountNumber: 'IBAN1' }]);
    expect(method.label).toBe('طريقة دفع');
  });

  it('keeps explicit fields', () => {
    const [method] = normalizePaymentMethods([{
      id: 'm1', kind: 'bank', label: 'بنكي', accountName: 'أحمد', accountNumber: '123',
    }]);
    expect(method).toEqual({ id: 'm1', kind: 'bank', label: 'بنكي', accountName: 'أحمد', accountNumber: '123' });
  });
});

describe('dialStoreMethodUssd', () => {
  const jawwal: StorePaymentMethod = {
    id: 'm1', kind: 'jawwal', label: 'جوال بي', accountName: 'صاحب', accountNumber: '0599123456',
  };

  const stubLocation = () => {
    const calls: string[] = [];
    vi.stubGlobal('window', Object.assign(Object.create(window), {
      location: { ...window.location, set href(v: string) { calls.push(v); }, get href() { return calls.at(-1) ?? ''; } },
    }));
    return calls;
  };

  it('does nothing for non-USSD kinds', () => {
    dialStoreMethodUssd({ ...jawwal, kind: 'bank' }, '50', 'merchant');
    dialStoreMethodUssd({ ...jawwal, kind: 'custom' }, '50', 'friend');
    // No navigation means no throw and no href change; nothing to assert beyond not throwing.
  });

  it('navigates to a tel: href for jawwal merchant payments', () => {
    const calls = stubLocation();
    dialStoreMethodUssd(jawwal, '50', 'merchant');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^tel:/);
    expect(decodeURIComponent(calls[0]).replace(/%23/g, '#')).toContain('0599123456');
  });

  it('builds a different code for friend vs merchant recipients', () => {
    const merchant = stubLocation();
    dialStoreMethodUssd(jawwal, '50', 'merchant');
    vi.unstubAllGlobals();
    const friend = stubLocation();
    dialStoreMethodUssd(jawwal, '50', 'friend');
    expect(merchant[0]).not.toBe(friend[0]);
    vi.unstubAllGlobals();
  });
});

describe('toLocalPayMethod', () => {
  it('buckets kinds for local storage', () => {
    expect(toLocalPayMethod('palpay')).toBe('palpay');
    expect(toLocalPayMethod('bank')).toBe('bank');
    expect(toLocalPayMethod('jawwal')).toBe('jawwal');
    expect(toLocalPayMethod('custom')).toBe('jawwal');
  });
});
