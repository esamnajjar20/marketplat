/**
 * notificationEmailFallback pure-rules unit coverage (coverage batch 8).
 */
import {
  DIGEST_MAX_ITEMS,
  EMAIL_FALLBACK_TYPES,
  emailFallbackGapKey,
  isEmailFallbackType,
  summarizeDigest,
  userWantsEmailFallback,
} from '../../src/shared/email/notificationEmailFallback';

describe('EMAIL_FALLBACK_TYPES / isEmailFallbackType', () => {
  it('keeps transactional types and excludes marketing and bulk types', () => {
    for (const type of ['NEW_MESSAGE', 'APPOINTMENT_UPDATE', 'STORE_MEMBER_INVITED']) {
      expect(isEmailFallbackType(type)).toBe(true);
    }
    for (const type of [
      'PROMOTION',
      'WEEKLY_ADS_REPORT',
      'STORE_NEW_PRODUCT',
      'STORE_PRODUCT_RESTOCKED',
      'FAV_AD_PRICE_DROP',
      'SAVED_SEARCH_MATCH',
    ]) {
      expect(isEmailFallbackType(type)).toBe(false);
    }
    expect(EMAIL_FALLBACK_TYPES).toHaveLength(9);
  });

  it('rejects non-strings and unknown strings', () => {
    expect(isEmailFallbackType(undefined)).toBe(false);
    expect(isEmailFallbackType(null)).toBe(false);
    expect(isEmailFallbackType(42)).toBe(false);
    expect(isEmailFallbackType('new_message')).toBe(false); // case-sensitive
  });
});

describe('userWantsEmailFallback', () => {
  it('is opt-in only: emailFallback === true', () => {
    expect(userWantsEmailFallback({ emailFallback: true })).toBe(true);
    expect(userWantsEmailFallback({ emailFallback: false })).toBe(false);
    expect(userWantsEmailFallback({ emailFallback: 'true' })).toBe(false);
    expect(userWantsEmailFallback({})).toBe(false);
    expect(userWantsEmailFallback(null)).toBe(false);
    expect(userWantsEmailFallback(undefined)).toBe(false);
    expect(userWantsEmailFallback(['emailFallback'])).toBe(false);
  });
});

describe('summarizeDigest', () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ title: `t${i}`, body: `b${i}` }));

  it('caps the rendered items at DIGEST_MAX_ITEMS and counts the rest', () => {
    const summary = summarizeDigest(items, 9);
    expect(summary.shown).toHaveLength(DIGEST_MAX_ITEMS);
    expect(summary.more).toBe(4);
    expect(summary.subject).toContain('9');
  });

  it('uses the single-item subject for exactly one unread', () => {
    const summary = summarizeDigest([{ title: 'رسالة جديدة', body: 'x' }], 1);
    expect(summary.subject).toBe('رسالة جديدة — سوق غزة');
    expect(summary.more).toBe(0);
  });

  it('falls back to the plural subject when the list is empty but the count says otherwise', () => {
    const summary = summarizeDigest([], 3);
    expect(summary.shown).toHaveLength(0);
    expect(summary.subject).toContain('3');
  });

  it('never reports a negative remainder when the stored count lags', () => {
    const summary = summarizeDigest(items.slice(0, 2), 1);
    expect(summary.more).toBe(0);
    expect(summary.subject).toContain('2');
  });
});

describe('emailFallbackGapKey', () => {
  it('scopes the gap key per user', () => {
    expect(emailFallbackGapKey('u1')).toBe('emailfb_gap_u1');
    expect(emailFallbackGapKey('u2')).not.toBe(emailFallbackGapKey('u1'));
  });
});
