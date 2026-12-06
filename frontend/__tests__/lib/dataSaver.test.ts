/**
 * Unit tests for the data-saver flag.
 * Place under: frontend/__tests__/lib/dataSaver.test.ts
 * Run: npx vitest run __tests__/lib/dataSaver.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const KEY = 'marketplat:data-saver';

type Conn = { effectiveType?: string; saveData?: boolean; downlink?: number; rtt?: number };

function setConnection(conn: Conn | undefined) {
  Object.defineProperty(window.navigator, 'connection', {
    value: conn,
    configurable: true,
    writable: true,
  });
}

async function loadModule() {
  return import('@/lib/dataSaver');
}

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  setConnection(undefined);
});

afterEach(() => {
  setConnection(undefined);
});

describe('isDataSaverEnabled', () => {
  it('is false before hydration even when a preference is stored', async () => {
    window.localStorage.setItem(KEY, '1');
    const { isDataSaverEnabled } = await loadModule();
    expect(isDataSaverEnabled()).toBe(false);
  });

  it('honours the stored preference after hydration', async () => {
    window.localStorage.setItem(KEY, '1');
    const { isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    expect(isDataSaverEnabled()).toBe(true);
  });

  it('is false after hydration with no preference and a clean connection', async () => {
    const { isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    expect(isDataSaverEnabled()).toBe(false);
  });

  it('follows the connection saveData hint', async () => {
    setConnection({ saveData: true, effectiveType: '4g' });
    const { isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    expect(isDataSaverEnabled()).toBe(true);
  });

  it.each(['slow-2g', '2g', '3g'])('follows a %s effectiveType', async (effectiveType) => {
    setConnection({ effectiveType });
    const { isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    expect(isDataSaverEnabled()).toBe(true);
  });

  it('ignores a fast effectiveType', async () => {
    setConnection({ effectiveType: '4g' });
    const { isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    expect(isDataSaverEnabled()).toBe(false);
  });

  it('follows a very low downlink or very high rtt', async () => {
    setConnection({ downlink: 1.0 });
    let mod = await loadModule();
    mod.hydrateDataSaver();
    expect(mod.isDataSaverEnabled()).toBe(true);

    vi.resetModules();
    setConnection({ rtt: 2_000 });
    mod = await loadModule();
    mod.hydrateDataSaver();
    expect(mod.isDataSaverEnabled()).toBe(true);
  });
});

describe('setDataSaverEnabled', () => {
  it('persists the choice and notifies listeners', async () => {
    const { setDataSaverEnabled, isDataSaverEnabled, hydrateDataSaver } = await loadModule();
    hydrateDataSaver();
    const seen: boolean[] = [];
    window.addEventListener('marketplat:data-saver', (e) => seen.push((e as CustomEvent).detail));

    setDataSaverEnabled(true);
    expect(window.localStorage.getItem(KEY)).toBe('1');
    expect(isDataSaverEnabled()).toBe(true);

    setDataSaverEnabled(false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(isDataSaverEnabled()).toBe(false);
    expect(seen).toEqual([true, false]);
  });
});
