/**
 * __tests__/unit/lib/offlineFreshness.test.ts
 * Unified offline staleness gates and Arabic freshness labels.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const isDeviceOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline }));

import {
  OFFLINE_STALE_AFTER_MS,
  isOfflineStale,
  isOfflineHardExpired,
  formatOfflineSavedAt,
  offlineFreshnessLabel,
} from '@/lib/offlineFreshness';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

beforeEach(() => isDeviceOffline.mockReset().mockReturnValue(false));
afterEach(() => vi.unstubAllGlobals());

describe('isOfflineStale', () => {
  it('treats missing or invalid savedAt as stale', () => {
    expect(isOfflineStale(null)).toBe(true);
    expect(isOfflineStale(undefined)).toBe(true);
    expect(isOfflineStale('')).toBe(true);
    expect(isOfflineStale('not-a-date')).toBe(true);
  });

  it('treats future timestamps as stale (clock skew safe default)', () => {
    expect(isOfflineStale(new Date(Date.now() + 60_000).toISOString())).toBe(true);
  });

  it('is false inside the threshold and true beyond it', () => {
    expect(isOfflineStale(minutesAgo(1), 'list')).toBe(false);
    expect(isOfflineStale(new Date(Date.now() - OFFLINE_STALE_AFTER_MS.list - 1000).toISOString(), 'list')).toBe(true);
  });

  it('applies the per-kind threshold', () => {
    const justInsideHard = new Date(Date.now() - OFFLINE_STALE_AFTER_MS.hard + 60_000).toISOString();
    expect(isOfflineHardExpired(justInsideHard)).toBe(false);
    expect(isOfflineHardExpired(new Date(Date.now() - OFFLINE_STALE_AFTER_MS.hard - 60_000).toISOString())).toBe(true);
    expect(isOfflineHardExpired(null)).toBe(true);
  });
});

describe('formatOfflineSavedAt', () => {
  it('is empty for missing or invalid input', () => {
    expect(formatOfflineSavedAt(null)).toBe('');
    expect(formatOfflineSavedAt('junk')).toBe('');
  });

  it('says "now" under a minute', () => {
    expect(formatOfflineSavedAt(new Date().toISOString())).toBe('آخر تحديث: الآن تقريبًا');
  });

  it('reports minutes under an hour', () => {
    expect(formatOfflineSavedAt(minutesAgo(5))).toBe('آخر تحديث: منذ 5 دقيقة');
    expect(formatOfflineSavedAt(minutesAgo(59))).toBe('آخر تحديث: منذ 59 دقيقة');
  });

  it('reports hours under 48', () => {
    expect(formatOfflineSavedAt(minutesAgo(60 * 5))).toBe('آخر تحديث: منذ 5 ساعة');
    expect(formatOfflineSavedAt(minutesAgo(60 * 47))).toBe('آخر تحديث: منذ 47 ساعة');
  });

  it('falls back to a formatted date beyond 48 hours', () => {
    const label = formatOfflineSavedAt(minutesAgo(60 * 72));
    expect(label).toMatch(/^آخر تحديث: /);
    expect(label).not.toContain('ساعة');
  });
});

describe('offlineFreshnessLabel', () => {
  it('is empty when online and fresh', () => {
    expect(offlineFreshnessLabel(minutesAgo(1))).toBe('آخر تحديث: منذ 1 دقيقة');
  });

  it('flags missing data when offline', () => {
    isDeviceOffline.mockReturnValue(true);
    expect(offlineFreshnessLabel(null)).toBe('بيانات غير متوفرة دون اتصال');
  });

  it('is empty for missing data while online', () => {
    expect(offlineFreshnessLabel(null)).toBe('');
  });

  it('marks stale data as possibly outdated while online', () => {
    const stale = new Date(Date.now() - OFFLINE_STALE_AFTER_MS.list - 60_000).toISOString();
    expect(offlineFreshnessLabel(stale)).toContain('قد تكون قديمة');
  });

  it('marks offline data with the offline suffix', () => {
    isDeviceOffline.mockReturnValue(true);
    expect(offlineFreshnessLabel(minutesAgo(5))).toContain('(دون اتصال)');
  });

  it('honors an explicit isOffline override', () => {
    expect(offlineFreshnessLabel(null, { isOffline: true })).toBe('بيانات غير متوفرة دون اتصال');
    expect(offlineFreshnessLabel(minutesAgo(5), { isOffline: false })).not.toContain('دون اتصال');
  });
});
