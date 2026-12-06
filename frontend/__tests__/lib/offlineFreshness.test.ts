/**
 * Unit tests for offline freshness helpers.
 * Thresholds come from lib/cache-policy.json:
 * list 30min, profile 15min, messages 5min, hard 24h.
 * Place under: frontend/__tests__/lib/offlineFreshness.test.ts
 * Run: npx vitest run __tests__/lib/offlineFreshness.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  OFFLINE_STALE_AFTER_MS,
  isOfflineStale,
  isOfflineHardExpired,
  formatOfflineSavedAt,
  offlineFreshnessLabel,
} from '@/lib/offlineFreshness';

const NOW = new Date('2026-06-15T12:00:00Z').getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('OFFLINE_STALE_AFTER_MS', () => {
  it('mirrors the cache policy thresholds', () => {
    expect(OFFLINE_STALE_AFTER_MS.list).toBe(1_800_000);
    expect(OFFLINE_STALE_AFTER_MS.profile).toBe(900_000);
    expect(OFFLINE_STALE_AFTER_MS.messages).toBe(300_000);
    expect(OFFLINE_STALE_AFTER_MS.hard).toBe(86_400_000);
  });
});

describe('isOfflineStale', () => {
  it('treats missing or invalid savedAt as stale', () => {
    expect(isOfflineStale(null)).toBe(true);
    expect(isOfflineStale(undefined)).toBe(true);
    expect(isOfflineStale('not-a-date')).toBe(true);
  });

  it('treats a future savedAt as stale', () => {
    expect(isOfflineStale(new Date(NOW + 60_000).toISOString())).toBe(true);
  });

  it('is fresh within the list threshold and stale beyond it', () => {
    expect(isOfflineStale(ago(10 * 60_000), 'list')).toBe(false);
    expect(isOfflineStale(ago(31 * 60_000), 'list')).toBe(true);
  });

  it('uses the tighter messages threshold', () => {
    expect(isOfflineStale(ago(4 * 60_000), 'messages')).toBe(false);
    expect(isOfflineStale(ago(6 * 60_000), 'messages')).toBe(true);
    // Same age is still fresh for lists.
    expect(isOfflineStale(ago(6 * 60_000), 'list')).toBe(false);
  });
});

describe('isOfflineHardExpired', () => {
  it('treats missing savedAt as expired', () => {
    expect(isOfflineHardExpired(null)).toBe(true);
    expect(isOfflineHardExpired('')).toBe(true);
  });

  it('is not expired within 24h and expired beyond it', () => {
    expect(isOfflineHardExpired(ago(23 * 3_600_000))).toBe(false);
    expect(isOfflineHardExpired(ago(25 * 3_600_000))).toBe(true);
  });
});

describe('formatOfflineSavedAt', () => {
  it('returns empty for missing or invalid input', () => {
    expect(formatOfflineSavedAt(null)).toBe('');
    expect(formatOfflineSavedAt('garbage')).toBe('');
  });

  it('labels sub-minute ages as now-ish', () => {
    expect(formatOfflineSavedAt(ago(30_000))).toBe('آخر تحديث: الآن تقريبًا');
  });

  it('labels minutes and hours', () => {
    expect(formatOfflineSavedAt(ago(5 * 60_000))).toBe('آخر تحديث: منذ 5 دقيقة');
    expect(formatOfflineSavedAt(ago(3 * 3_600_000))).toBe('آخر تحديث: منذ 3 ساعة');
  });

  it('falls back to a formatted timestamp after 48 hours', () => {
    const label = formatOfflineSavedAt(ago(49 * 3_600_000));
    expect(label.startsWith('آخر تحديث: ')).toBe(true);
    expect(label).not.toContain('ساعة');
    expect(label).not.toContain('دقيقة');
  });
});

describe('offlineFreshnessLabel', () => {
  it('warns when there is no data and the device is offline', () => {
    expect(offlineFreshnessLabel(null, { isOffline: true })).toBe('بيانات غير متوفرة دون اتصال');
  });

  it('is empty when there is no data but the device is online', () => {
    expect(offlineFreshnessLabel(null, { isOffline: false })).toBe('');
  });

  it('marks fresh data shown offline', () => {
    expect(offlineFreshnessLabel(ago(5 * 60_000), { isOffline: true })).toBe(
      'آخر تحديث: منذ 5 دقيقة (دون اتصال)',
    );
  });

  it('flags stale data while online', () => {
    expect(offlineFreshnessLabel(ago(45 * 60_000), { isOffline: false, kind: 'list' })).toBe(
      'آخر تحديث: منذ 45 دقيقة — قد تكون قديمة',
    );
  });

  it('returns the plain relative label for fresh online data', () => {
    expect(offlineFreshnessLabel(ago(5 * 60_000), { isOffline: false, kind: 'list' })).toBe(
      'آخر تحديث: منذ 5 دقيقة',
    );
  });
});
