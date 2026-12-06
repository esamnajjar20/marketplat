import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  userId: 'user-1' as string | null,
}));

vi.mock('@/lib/offlineUserScope', () => ({
  getCurrentOfflineUserId: vi.fn(() => h.userId),
}));
vi.mock('@/lib/browserStorage', () => ({
  safeStorageGet: vi.fn((k: string) => h.store.get(k) ?? null),
  safeStorageSet: vi.fn((k: string, v: string) => { h.store.set(k, v); }),
  safeStorageRemove: vi.fn((k: string) => { h.store.delete(k); }),
}));
vi.mock('@/lib/formatters', () => ({
  formatDayMonthTime: vi.fn((at: number) => `fmt:${at}`),
}));

import {
  getActivityKindLabel,
  listOfflineActivity,
  logOfflineActivity,
  clearOfflineActivity,
  formatActivityTime,
} from '@/lib/offlineActivityLog';

const KEY = 'offline-hub:activity-log-v1';

beforeEach(() => {
  h.store.clear();
  h.userId = 'user-1';
});

describe('getActivityKindLabel', () => {
  it('returns Arabic labels for known kinds', () => {
    expect(getActivityKindLabel('sync_ok')).toBe('مزامنة ناجحة');
    expect(getActivityKindLabel('sync_fail')).toBe('تعذّر الإرسال');
    expect(getActivityKindLabel('draft_saved')).toBe('مسودة');
    expect(getActivityKindLabel('hub_open')).toBe('فتح المركز');
  });
  it('falls back to the kind itself for unknown values', () => {
    expect(getActivityKindLabel('mystery' as never)).toBe('mystery');
  });
});

describe('logOfflineActivity / listOfflineActivity', () => {
  it('starts empty', () => {
    expect(listOfflineActivity()).toEqual([]);
  });

  it('prepends new entries newest-first with kind, message and timestamp', () => {
    logOfflineActivity('sync_ok', 'أول');
    logOfflineActivity('sync_fail', 'ثان');
    const items = listOfflineActivity();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'sync_fail', message: 'ثان' });
    expect(items[1]).toMatchObject({ kind: 'sync_ok', message: 'أول' });
    expect(items[0].at).toBeGreaterThan(0);
    expect(items[0].id).toBeTruthy();
  });

  it('respects the list limit', () => {
    for (let i = 0; i < 5; i++) logOfflineActivity('hub_open', `m${i}`);
    expect(listOfflineActivity(3)).toHaveLength(3);
    expect(listOfflineActivity()).toHaveLength(5);
  });

  it('caps the stored log at 30 entries', () => {
    for (let i = 0; i < 35; i++) logOfflineActivity('queue_retry', `m${i}`);
    const raw = JSON.parse(h.store.get(`${KEY}:user-1`)!) as unknown[];
    expect(raw).toHaveLength(30);
  });

  it('scopes the storage key to the current user and to guest', () => {
    logOfflineActivity('sync_ok', 'للمستخدم');
    expect(h.store.has(`${KEY}:user-1`)).toBe(true);
    h.userId = null;
    logOfflineActivity('sync_ok', 'للضيف');
    expect(h.store.has(`${KEY}:guest`)).toBe(true);
    expect(listOfflineActivity()).toHaveLength(1);
  });

  it('returns empty on corrupt stored JSON', () => {
    h.store.set(`${KEY}:user-1`, '{not-json');
    expect(listOfflineActivity()).toEqual([]);
  });

  it('dispatches the offline-hub:activity event on write', () => {
    const seen: string[] = [];
    window.addEventListener('offline-hub:activity', () => seen.push('x'));
    logOfflineActivity('hub_open', 'm');
    expect(seen).toHaveLength(1);
  });
});

describe('clearOfflineActivity', () => {
  it('removes the stored log and notifies listeners', () => {
    logOfflineActivity('sync_ok', 'm');
    const seen: string[] = [];
    window.addEventListener('offline-hub:activity', () => seen.push('x'));
    clearOfflineActivity();
    expect(h.store.has(`${KEY}:user-1`)).toBe(false);
    expect(listOfflineActivity()).toEqual([]);
    expect(seen).toHaveLength(1);
  });
});

describe('formatActivityTime', () => {
  it('delegates to formatDayMonthTime', () => {
    expect(formatActivityTime(1234)).toBe('fmt:1234');
  });
});
