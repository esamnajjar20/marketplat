/**
 * __tests__/unit/lib/warmingPreferences.test.ts
 * Warming modes for /settings/offline — including the GLOBAL-OPTIMIZATION-1A
 * lock that keeps warming disabled regardless of any persisted value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getWarmingMode,
  setWarmingMode,
  onWarmingModeChange,
  WARMING_MODE_LABELS,
  WARMING_MODE_DESCRIPTIONS,
} from '@/lib/warmingPreferences';

const STORAGE_KEY = 'marketplat:warming-pref';

beforeEach(() => {
  localStorage.clear();
  setWarmingMode('off');
});

describe('the warming lock', () => {
  it('always reports off even when a previous session stored fast or full', () => {
    localStorage.setItem(STORAGE_KEY, 'full');
    expect(getWarmingMode()).toBe('off');
    // And it rewrites the stored value so the preference cannot resurface.
    expect(localStorage.getItem(STORAGE_KEY)).toBe('off');
  });

  it('getWarmingMode never throws in restricted storage', () => {
    localStorage.clear();
    expect(() => getWarmingMode()).not.toThrow();
  });
});

describe('setWarmingMode / onWarmingModeChange', () => {
  it('persists the mode and notifies listeners', () => {
    const listener = vi.fn();
    onWarmingModeChange(listener);
    setWarmingMode('fast');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('fast');
    expect(listener).toHaveBeenCalledWith('fast');
  });

  it('calls a new subscriber immediately with the current mode', () => {
    const listener = vi.fn();
    onWarmingModeChange(listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stops notifying after unsubscribe and survives a throwing listener', () => {
    // Subscribe fires the listener immediately WITHOUT a try/catch, so only
    // throws on later notifications are swallowed.
    let calls = 0;
    const throwing = vi.fn(() => { calls += 1; if (calls > 1) throw new Error('boom'); });
    const healthy = vi.fn();
    const unsub = onWarmingModeChange(throwing);
    onWarmingModeChange(healthy);
    expect(() => setWarmingMode('full')).not.toThrow();
    expect(healthy).toHaveBeenCalledWith('full');
    unsub();
    setWarmingMode('fast');
    expect(throwing).toHaveBeenCalledTimes(2); // initial + full
  });
});

describe('labels and descriptions', () => {
  it('provides Arabic copy for all three modes', () => {
    for (const mode of ['off', 'fast', 'full'] as const) {
      expect(WARMING_MODE_LABELS[mode]).toBeTruthy();
      expect(WARMING_MODE_DESCRIPTIONS[mode]).toBeTruthy();
    }
    expect(WARMING_MODE_LABELS.off).toBe('إيقاف التسخين');
  });
});
