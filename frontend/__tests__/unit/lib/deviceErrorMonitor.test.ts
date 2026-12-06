/**
 * __tests__/unit/lib/deviceErrorMonitor.test.ts
 * Device diagnostics journal: redaction, dedupe, breadcrumbs, reproduce mode,
 * console/fetch capture, DOM event capture and clearing. The module monkey-
 * patches console/fetch/Storage on import, so originals are restored after
 * every test and each test re-imports a fresh copy (jsdom has no IndexedDB,
 * so the localStorage mirror path is what runs here).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const originalConsole = { error: console.error, warn: console.warn, log: console.log };
const originalFetch = globalThis.fetch;
const originalSetItem = Storage.prototype.setItem;
const originalRemoveItem = Storage.prototype.removeItem;
const originalPushState = history.pushState;
const originalReplaceState = history.replaceState;

const JOURNAL_KEY = 'marketplat:device-error-journal:v1';
const REPRO_KEY = 'marketplat:device-errors:reproduce-mode';

const fetchMock = vi.fn();

type Mod = typeof import('@/lib/deviceErrorMonitor');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  delete window.__marketplatDeviceErrorCaptureInstalled;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  return import('@/lib/deviceErrorMonitor');
};

const okResponse = () => new Response('{}', { status: 200 });

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  console.error = originalConsole.error;
  console.warn = originalConsole.warn;
  console.log = originalConsole.log;
  Storage.prototype.setItem = originalSetItem;
  Storage.prototype.removeItem = originalRemoveItem;
  history.pushState = originalPushState;
  history.replaceState = originalReplaceState;
  vi.stubGlobal('fetch', originalFetch);
  vi.unstubAllGlobals();
});

describe('console capture', () => {
  it('records console.error with redacted secrets', async () => {
    const mod = await fresh();
    console.error('فشل الطلب access_token=supersecretvalue123');
    const records = mod.getDeviceErrors();
    expect(records).toHaveLength(1);
    expect(records[0].category).toBe('console');
    expect(records[0].severity).toBe('error');
    expect(records[0].message).toContain('[REDACTED]');
    expect(records[0].message).not.toContain('supersecretvalue123');
    expect(records[0].count).toBe(1);
  });

  it('dedupes the same error inside the 4s window into a count bump', async () => {
    const mod = await fresh();
    console.error('نفس الخطأ');
    console.error('نفس الخطأ');
    const records = mod.getDeviceErrors();
    expect(records).toHaveLength(1);
    expect(records[0].count).toBe(2);
  });

  it('normalizes long numbers in the fingerprint so minified ids dedupe', async () => {
    const mod = await fresh();
    console.error('خطأ في العنصر 123456');
    console.error('خطأ في العنصر 987654');
    expect(mod.getDeviceErrors()).toHaveLength(1);
    expect(mod.getDeviceErrors()[0].count).toBe(2);
  });

  it('keeps distinct messages as distinct records, newest first', async () => {
    const mod = await fresh();
    console.error('الخطأ الأول');
    console.error('الخطأ الثاني');
    const records = mod.getDeviceErrors();
    expect(records).toHaveLength(2);
    expect(records[0].message).toContain('الخطأ الثاني');
  });

  it('classifies React hydration errors with DOM details', async () => {
    const mod = await fresh();
    console.error('Warning: Text content does not match. React error #418');
    const records = mod.getDeviceErrors();
    expect(records[0].category).toBe('hydration');
    expect(() => JSON.parse(records[0].details ?? '')).not.toThrow();
  });

  it('records console.warn as a warning', async () => {
    const mod = await fresh();
    console.warn('تحذير تجريبي');
    expect(mod.getDeviceErrors()[0]).toMatchObject({ category: 'console', severity: 'warning' });
  });

  it('ignores console.log unless reproduce mode is on', async () => {
    const mod = await fresh();
    console.log('سطر تشخيصي');
    expect(mod.getDeviceErrors()).toHaveLength(0);
    mod.setReproduceMode(true);
    console.log('سطر تشخيصي');
    const records = mod.getDeviceErrors();
    expect(records.some((r) => r.severity === 'debug')).toBe(true);
  });

  it('captures Error objects with their stack', async () => {
    const mod = await fresh();
    console.error(new Error('فشل غير متوقع'));
    const records = mod.getDeviceErrors();
    expect(records[0].title).toContain('فشل غير متوقع');
    expect(records[0].stack).toBeDefined();
  });
});

describe('reproduce mode', () => {
  it('round-trips via localStorage', async () => {
    const mod = await fresh();
    expect(mod.isReproduceMode()).toBe(false);
    mod.setReproduceMode(true);
    expect(localStorage.getItem(REPRO_KEY)).toBe('1');
    expect(mod.isReproduceMode()).toBe(true);
    mod.setReproduceMode(false);
    expect(localStorage.getItem(REPRO_KEY)).toBeNull();
    expect(mod.isReproduceMode()).toBe(false);
  });
});

describe('breadcrumbs', () => {
  const lastRecordBreadcrumbs = async (mod: Mod) => {
    console.error('سجل مرفق بفتات');
    return mod.getDeviceErrors()[0].breadcrumbs ?? [];
  };

  it('attaches recent breadcrumbs to the next record', async () => {
    const mod = await fresh();
    mod.addBreadcrumb('click', 'زر الحفظ', { tag: 'button' });
    const crumbs = await lastRecordBreadcrumbs(mod);
    expect(crumbs.some((c) => c.category === 'click' && c.message === 'زر الحفظ')).toBe(true);
  });

  it('caps breadcrumbs at 20', async () => {
    const mod = await fresh();
    for (let i = 0; i < 30; i++) mod.addBreadcrumb('click', `نقرة ${i}`);
    const crumbs = await lastRecordBreadcrumbs(mod);
    expect(crumbs.length).toBeLessThanOrEqual(20);
    expect(crumbs.some((c) => c.message === 'نقرة 0')).toBe(false);
    expect(crumbs.some((c) => c.message === 'نقرة 29')).toBe(true);
  });

  it('strips sensitive data keys and redacts Bearer tokens in messages', async () => {
    const mod = await fresh();
    mod.addBreadcrumb('api', 'Authorization: Bearer abc.def.ghi', {
      token: 'x', password: 'y', email: 'e', safe: 'v',
    });
    const crumbs = await lastRecordBreadcrumbs(mod);
    const crumb = crumbs.find((c) => c.category === 'api');
    expect(crumb?.message).toContain('Bearer [REDACTED]');
    expect(crumb?.data).toEqual({ safe: 'v' });
  });

  it('records navigation breadcrumbs from history.pushState', async () => {
    const mod = await fresh();
    history.pushState({}, '', '/ads/some-ad?secret=1');
    const crumbs = await lastRecordBreadcrumbs(mod);
    expect(crumbs.some((c) => c.category === 'navigation' && c.message === '/ads/some-ad')).toBe(true);
    history.pushState({}, '', '/');
  });
});

describe('fetch capture', () => {
  it('records HTTP 5xx responses and passes the response through', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(new Response('err', { status: 503, statusText: 'Service Unavailable' }));
    const res = await window.fetch('https://api.test/api/v1/ads');
    expect(res.status).toBe(503);
    const records = mod.getDeviceErrors();
    expect(records[0]).toMatchObject({ category: 'http-server', severity: 'error', source: 'https://api.test/api/v1/ads' });
    expect(records[0].title).toContain('503');
  });

  it('does not record 4xx responses', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(new Response('no', { status: 404 }));
    await window.fetch('https://api.test/api/v1/ads/missing');
    expect(mod.getDeviceErrors()).toHaveLength(0);
  });

  it('records network failures and rethrows', async () => {
    const mod = await fresh();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(window.fetch('https://api.test/api/v1/ads')).rejects.toThrow('Failed to fetch');
    expect(mod.getDeviceErrors()[0].category).toBe('network-request');
  });

  it('ignores AbortError cancellations', async () => {
    const mod = await fresh();
    fetchMock.mockRejectedValue(new DOMException('The user aborted a request.', 'AbortError'));
    await expect(window.fetch('https://api.test/api/v1/ads')).rejects.toThrow();
    expect(mod.getDeviceErrors()).toHaveLength(0);
  });

  it('never records failures of the error-reporting endpoint itself', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(new Response('err', { status: 500 }));
    await window.fetch('https://api.test/observability/client-error');
    fetchMock.mockRejectedValue(new TypeError('down'));
    await expect(window.fetch('https://api.test/observability/client-error')).rejects.toThrow();
    expect(mod.getDeviceErrors()).toHaveLength(0);
  });
});

describe('DOM event capture', () => {
  it('records window runtime errors with source position', async () => {
    const mod = await fresh();
    window.dispatchEvent(new ErrorEvent('error', {
      message: 'Script error', filename: 'https://app.test/assets/app.js?x=1', lineno: 12, colno: 34,
      error: new Error('Script error'),
    }));
    const records = mod.getDeviceErrors();
    expect(records[0].category).toBe('runtime');
    expect(records[0].source).toBe('https://app.test/assets/app.js');
    expect(records[0].line).toBe(12);
    expect(records[0].column).toBe(34);
  });

  it('records resource load failures on elements', async () => {
    const mod = await fresh();
    const img = document.createElement('img');
    img.src = 'https://cdn.test/missing.png';
    document.body.appendChild(img);
    img.dispatchEvent(new Event('error'));
    const records = mod.getDeviceErrors();
    expect(records[0].category).toBe('resource-load');
    expect(records[0].severity).toBe('network');
    img.remove();
  });

  it('records unhandled promise rejections', async () => {
    const mod = await fresh();
    const event = Object.assign(new Event('unhandledrejection'), { reason: new Error('وعد مرفوض') });
    window.dispatchEvent(event);
    expect(mod.getDeviceErrors()[0].category).toBe('promise');
  });

  it('records connectivity drops and recoveries', async () => {
    const mod = await fresh();
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    const categories = mod.getDeviceErrors().map((r) => `${r.category}:${r.severity}`);
    expect(categories).toContain('connectivity:network');
    expect(categories).toContain('connectivity:warning');
  });
});

describe('journal management', () => {
  it('mirrors records to localStorage and clears them', async () => {
    const mod = await fresh();
    console.error('خطأ محفوظ');
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? '[]')).toHaveLength(1);
    mod.clearDeviceErrors();
    expect(mod.getDeviceErrors()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? '[]')).toHaveLength(0);
  });

  it('dispatches an update event on changes and on clear', async () => {
    const mod = await fresh();
    const seen: string[] = [];
    window.addEventListener(mod.DEVICE_ERRORS_EVENT, () => seen.push('hit'));
    console.error('حدث');
    mod.clearDeviceErrors();
    expect(seen.length).toBeGreaterThanOrEqual(2);
  });

  it('getDeviceErrorsAsync falls back to the local journal without IndexedDB', async () => {
    const mod = await fresh();
    console.error('خطأ متزامن');
    const records = await mod.getDeviceErrorsAsync();
    expect(records).toHaveLength(1);
  });

  it('captures route, userAgent and online state on the record', async () => {
    const mod = await fresh();
    console.error('خطأ بالسياق');
    const record = mod.getDeviceErrors()[0];
    expect(record.route).toBe(window.location.pathname);
    expect(typeof record.userAgent).toBe('string');
    expect(record.online).toBe(true);
    expect(record.occurredAt).toBe(new Date(record.occurredAt).toISOString());
  });
});
