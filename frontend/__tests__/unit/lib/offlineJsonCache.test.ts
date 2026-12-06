import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  saved: [] as Array<{ key: string; field: string; data: unknown; userId?: string | null }>,
  store: new Map<string, unknown>(),
  cleared: [] as string[],
  saveOk: true,
}));

vi.mock('@/lib/offlineCacheEnvelope', () => ({
  saveOfflineEnvelope: vi.fn((key: string, field: string, data: unknown, userId?: string | null) => {
    h.saved.push({ key, field, data, userId });
    if (h.saveOk) h.store.set(key, { data, savedAt: 't', userId });
    return h.saveOk;
  }),
  getOfflineEnvelope: vi.fn((key: string, _field: string, _fb: unknown, _userId?: string | null) => {
    return h.store.has(key) ? h.store.get(key) : null;
  }),
  clearOfflineEnvelope: vi.fn((key: string) => {
    h.store.delete(key);
    h.cleared.push(key);
  }),
}));

import {
  saveOfflineJson,
  getOfflineJson,
  clearOfflineJson,
  clearAllOfflineJson,
  OFFLINE_JSON_KEYS,
} from '@/lib/offlineJsonCache';

beforeEach(() => {
  h.saved = [];
  h.store.clear();
  h.cleared = [];
  h.saveOk = true;
});

describe('saveOfflineJson', () => {
  it('prefixes the key and stores under the data field', () => {
    expect(saveOfflineJson('user-profile-self', { name: 'x' }, 'u1')).toBe(true);
    expect(h.saved[0]).toEqual({
      key: 'offline-json:user-profile-self',
      field: 'data',
      data: { name: 'x' },
      userId: 'u1',
    });
  });

  it('propagates envelope write failures', () => {
    h.saveOk = false;
    expect(saveOfflineJson('k', {}, null)).toBe(false);
  });
});

describe('getOfflineJson', () => {
  it('returns the stored envelope', () => {
    saveOfflineJson('k', { v: 1 });
    expect(getOfflineJson('k')).toMatchObject({ data: { v: 1 } });
  });
  it('returns null for missing keys', () => {
    expect(getOfflineJson('nope')).toBeNull();
  });
});

describe('clearOfflineJson / clearAllOfflineJson', () => {
  it('clears the prefixed key', () => {
    saveOfflineJson('k', {});
    clearOfflineJson('k');
    expect(h.cleared).toEqual(['offline-json:k']);
  });

  it('clearAllOfflineJson clears every known key', () => {
    clearAllOfflineJson();
    expect(h.cleared).toHaveLength(Object.keys(OFFLINE_JSON_KEYS).length);
    expect(h.cleared).toContain('offline-json:user-profile-self');
    expect(h.cleared).toContain('offline-json:appointments-mine');
  });
});

describe('OFFLINE_JSON_KEYS', () => {
  it('exposes the documented stable key names', () => {
    expect(OFFLINE_JSON_KEYS).toMatchObject({
      dashboardAttention: 'dashboard-attention',
      appointmentsMine: 'appointments-mine',
      userProfileSelf: 'user-profile-self',
      sellerProfileSelf: 'seller-profile-self',
      storeSelf: 'store-self',
      serviceProviderSelf: 'service-provider-self',
    });
  });
});
