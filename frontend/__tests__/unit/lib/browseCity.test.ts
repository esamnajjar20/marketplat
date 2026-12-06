/**
 * __tests__/unit/lib/browseCity.test.ts
 * Guest browse-city preference: storage contract, trimming, the ALL-cities
 * sentinel and the same-tab event bus.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  readBrowseCity,
  writeBrowseCity,
  subscribeBrowseCity,
  BROWSE_ALL_CITIES,
} from '@/lib/browseCity';

const STORAGE_KEY = 'home:browseCity';

beforeEach(() => localStorage.clear());

describe('readBrowseCity / writeBrowseCity', () => {
  it('returns undefined when nothing is stored', () => {
    expect(readBrowseCity()).toBeUndefined();
  });

  it('round-trips a city name', () => {
    writeBrowseCity('غزة');
    expect(readBrowseCity()).toBe('غزة');
  });

  it('trims whitespace and treats a blank write as the ALL sentinel', () => {
    writeBrowseCity('  رام الله  ');
    expect(readBrowseCity()).toBe('رام الله');
    writeBrowseCity('   ');
    expect(readBrowseCity()).toBe(BROWSE_ALL_CITIES);
    writeBrowseCity(undefined);
    expect(readBrowseCity()).toBe(BROWSE_ALL_CITIES);
  });

  it('reads a legacy sentinel value from storage', () => {
    localStorage.setItem(STORAGE_KEY, BROWSE_ALL_CITIES);
    expect(readBrowseCity()).toBe(BROWSE_ALL_CITIES);
  });

  it('treats an empty stored string as undefined', () => {
    localStorage.setItem(STORAGE_KEY, '');
    expect(readBrowseCity()).toBeUndefined();
  });
});

describe('subscribeBrowseCity', () => {
  it('fires the listener on same-tab writes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeBrowseCity(listener);
    writeBrowseCity('خان يونس');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    writeBrowseCity('دير البلح');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('fires on cross-tab storage events for the same key or a full clear', () => {
    const listener = vi.fn();
    subscribeBrowseCity(listener);
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'other-key' }));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
