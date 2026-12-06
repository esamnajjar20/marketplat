/**
 * __tests__/unit/lib/offlineHubPrefs.test.ts
 * Offline-hub prefs: wifi-only sync gating across connection types and
 * the describeNetworkForSync Arabic labels.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let offline = false;
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline: () => offline }));

import {
  getWifiOnlySync,
  setWifiOnlySync,
  shouldAutoSyncNow,
  describeNetworkForSync,
} from '@/lib/offlineHubPrefs';

const setConnection = (conn: unknown) => {
  Object.defineProperty(globalThis.navigator, 'connection', {
    configurable: true, value: conn,
  });
};

beforeEach(() => {
  offline = false;
  localStorage.clear();
  setConnection(undefined);
});
afterEach(() => setConnection(undefined));

describe('getWifiOnlySync / setWifiOnlySync', () => {
  it('defaults to false (sync on any connection)', () => {
    expect(getWifiOnlySync()).toBe(false);
  });

  it('persists and reads back both states', () => {
    setWifiOnlySync(true);
    expect(getWifiOnlySync()).toBe(true);
    setWifiOnlySync(false);
    expect(getWifiOnlySync()).toBe(false);
  });

  it('announces changes via the prefs-changed event', () => {
    const listener = vi.fn();
    window.addEventListener('offline-hub:prefs-changed', listener);
    setWifiOnlySync(true);
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener('offline-hub:prefs-changed', listener);
  });
});

describe('shouldAutoSyncNow', () => {
  it('never syncs while the device is offline', () => {
    offline = true;
    expect(shouldAutoSyncNow()).toBe(false);
  });

  it('syncs on any connection when wifi-only is off', () => {
    setConnection({ type: 'cellular' });
    expect(shouldAutoSyncNow()).toBe(true);
  });

  it('allows wifi/ethernet/wimax when wifi-only is on', () => {
    setWifiOnlySync(true);
    for (const type of ['wifi', 'ethernet', 'wimax']) {
      setConnection({ type });
      expect(shouldAutoSyncNow()).toBe(true);
    }
  });

  it('blocks cellular connections when wifi-only is on', () => {
    setWifiOnlySync(true);
    for (const type of ['cellular', '4g', '3g']) {
      setConnection({ type });
      expect(shouldAutoSyncNow()).toBe(false);
    }
  });

  it('blocks on saveData even on wifi', () => {
    setWifiOnlySync(true);
    setConnection({ type: 'wifi', saveData: true });
    expect(shouldAutoSyncNow()).toBe(false);
  });

  it('allows sync when the Network Information API is missing (fail-open)', () => {
    setWifiOnlySync(true);
    setConnection(undefined);
    expect(shouldAutoSyncNow()).toBe(true);
  });

  it('allows unknown/empty connection types', () => {
    setWifiOnlySync(true);
    setConnection({ type: '' });
    expect(shouldAutoSyncNow()).toBe(true);
  });
});

describe('describeNetworkForSync', () => {
  it('labels the offline state', () => {
    offline = true;
    expect(describeNetworkForSync()).toBe('غير متصل');
  });

  it('labels known connection types in Arabic', () => {
    setConnection({ type: 'wifi' });
    expect(describeNetworkForSync()).toBe('Wi‑Fi');
    setConnection({ type: 'ethernet' });
    expect(describeNetworkForSync()).toBe('سلكي');
    setConnection({ type: 'cellular' });
    expect(describeNetworkForSync()).toBe('بيانات الجوال');
  });

  it('falls back to a generic label without connection info', () => {
    expect(describeNetworkForSync()).toBe('متصل');
  });
});
