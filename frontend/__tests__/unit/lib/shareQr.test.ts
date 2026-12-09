/**
 * __tests__/unit/lib/shareQr.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
  decodeSharedPayload,
  encodeSharedAd,
  buildSharedAdUrl,
  readEncodedFromHash,
  KIND_LABEL,
  type SharedPayload,
} from '@/lib/shareQr';

const payload: SharedPayload = {
  kind: 'ad',
  title: 'سيارة كيا سيراتو 2015',
  price: '₪ 45,000',
  city: 'غزة',
  extra: 'مستعمل · تفاوض',
  desc: 'حالة ممتازة، فحص كامل',
};

describe('encode/decode round trip', () => {
  it('round-trips a full Arabic payload through base64url', () => {
    const encoded = encodeSharedAd(payload);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/); // base64url alphabet only
    expect(decodeSharedPayload(encoded)).toEqual(payload);
  });

  it('round-trips a null price as null', () => {
    const encoded = encodeSharedAd({ ...payload, price: null });
    expect(decodeSharedPayload(encoded)!.price).toBeNull();
  });

  it('truncates oversized fields to their caps', () => {
    const encoded = encodeSharedAd({
      ...payload,
      title: 'ع'.repeat(100),
      desc: 'و'.repeat(500),
      city: 'غ'.repeat(50),
      extra: 'ز'.repeat(80),
    });
    const decoded = decodeSharedPayload(encoded)!;
    expect(decoded.title).toHaveLength(60);
    expect(decoded.desc).toHaveLength(300);
    expect(decoded.city).toHaveLength(30);
    expect(decoded.extra).toHaveLength(40);
  });
});

describe('decodeSharedPayload hardening', () => {
  it('returns null for empty, malformed and non-base64 input', () => {
    expect(decodeSharedPayload('')).toBeNull();
    expect(decodeSharedPayload('!!!not-base64!!!')).toBeNull();
    expect(decodeSharedPayload('aGVsbG8')).toBeNull(); // valid b64, not JSON
  });

  it('rejects a payload with the wrong version', () => {
    const wrong = Buffer.from(JSON.stringify({ v: 2, k: 'ad', t: 'x' })).toString('base64url');
    expect(decodeSharedPayload(wrong)).toBeNull();
  });

  it('rejects a payload with an unknown kind or missing title', () => {
    const badKind = Buffer.from(JSON.stringify({ v: 1, k: 'yacht', t: 'x' })).toString('base64url');
    expect(decodeSharedPayload(badKind)).toBeNull();
    const noTitle = Buffer.from(JSON.stringify({ v: 1, k: 'ad', t: 42 })).toString('base64url');
    expect(decodeSharedPayload(noTitle)).toBeNull();
  });

  it('rejects an oversized encoded string before decoding', () => {
    expect(decodeSharedPayload('a'.repeat(12001))).toBeNull();
  });

  it('re-applies field caps to a crafted payload that bypassed the sender', () => {
    const crafted = Buffer.from(
      JSON.stringify({ v: 1, k: 'ad', t: 'x'.repeat(500), p: '9'.repeat(200), c: 'غ'.repeat(50), x: 'ز'.repeat(80), d: 'y'.repeat(1000) })
    ).toString('base64url');
    const decoded = decodeSharedPayload(crafted)!;
    expect(decoded.title).toHaveLength(60);
    expect(decoded.price).toHaveLength(40);
    expect(decoded.city).toHaveLength(30);
    expect(decoded.extra).toHaveLength(40);
    expect(decoded.desc).toHaveLength(300);
  });

  it('coerces non-string optional fields instead of leaking objects to the renderer', () => {
    const crafted = Buffer.from(
      JSON.stringify({ v: 1, k: 'ad', t: 'سيارة', p: 5, c: { city: 'غزة' }, x: ['مستعمل'], d: null })
    ).toString('base64url');
    expect(decodeSharedPayload(crafted)).toEqual({
      kind: 'ad', title: 'سيارة', price: null, city: '', extra: '', desc: '',
    });
  });

  it('defaults missing optional fields to empty strings', () => {
    const minimal = Buffer.from(JSON.stringify({ v: 1, k: 'store', t: 'متجر' })).toString('base64url');
    expect(decodeSharedPayload(minimal)).toEqual({
      kind: 'store', title: 'متجر', price: null, city: '', extra: '', desc: '',
    });
  });
});

describe('URL building and hash reading', () => {
  it('builds the /shared URL with the payload in the fragment', () => {
    const url = buildSharedAdUrl('https://marketplat.ps', 'abc123');
    expect(url).toBe('https://marketplat.ps/shared#d=abc123');
  });

  it('reads the payload back out of a location hash', () => {
    expect(readEncodedFromHash('#d=abc123')).toBe('abc123');
    expect(readEncodedFromHash('d=abc123')).toBe('abc123');
  });

  it('returns null for foreign or empty hashes', () => {
    expect(readEncodedFromHash('')).toBeNull();
    expect(readEncodedFromHash('#other=1')).toBeNull();
    expect(readEncodedFromHash('#d=')).toBeNull();
  });
});

describe('KIND_LABEL', () => {
  it('labels every kind in Arabic', () => {
    expect(KIND_LABEL).toEqual({ ad: 'إعلان', product: 'منتج', service: 'خدمة', store: 'متجر' });
  });
});
