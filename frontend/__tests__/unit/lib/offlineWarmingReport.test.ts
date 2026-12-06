/**
 * __tests__/unit/lib/offlineWarmingReport.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const reportClientError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/errorReporter', () => ({ reportClientError }));

const isDeviceOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline }));

const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@/lib/browserStorage', () => ({
  safeStorageGet: storage.get,
  safeStorageSet: storage.set,
}));

import { reportWarmingFailure } from '@/lib/offlineWarmingReport';

const base = { source: 'routes' as const, route: '/products', error: 'boom', attempts: 3 };

describe('reportWarmingFailure filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isDeviceOffline.mockReturnValue(false);
    storage.get.mockReturnValue(null);
  });

  it('reports an actionable failure with warming context', () => {
    reportWarmingFailure(base);
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'WarmingFailure', message: '[warming] routes /products failed: boom' }),
      expect.objectContaining({ source: 'routes', route: '/products', attempts: 3, warmingFailure: true }),
    );
  });

  it('stays silent when the device is offline', () => {
    isDeviceOffline.mockReturnValue(true);
    reportWarmingFailure(base);
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('skips first-attempt failures as transient', () => {
    reportWarmingFailure({ ...base, attempts: 1 });
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it.each([
    'AbortError',
    'signal is aborted without reason',
    'html-401 session expired',
    'html-403 forbidden',
    'html-404 missing',
    'chunk-404 gone',
    'missing-chunk-xyz',
    'low-threshold-3/10',
  ])('skips the expected-noise pattern %s', (error) => {
    reportWarmingFailure({ ...base, error });
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('stops reporting after the session cap of 5', () => {
    storage.get.mockImplementation((key: string) =>
      key === 'warming:report-count' ? '5' : null,
    );
    reportWarmingFailure(base);
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('skips a (source, route) reported within the last hour', () => {
    storage.get.mockImplementation((key: string) =>
      key === 'warming:reported' ? JSON.stringify({ 'routes:/products': Date.now() }) : null,
    );
    reportWarmingFailure(base);
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('reports the same route again after the cooldown', () => {
    storage.get.mockImplementation((key: string) =>
      key === 'warming:reported'
        ? JSON.stringify({ 'routes:/products': Date.now() - 61 * 60 * 1000 })
        : null,
    );
    reportWarmingFailure(base);
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('records the report in sessionStorage and bumps the session count', () => {
    reportWarmingFailure(base);
    expect(storage.set).toHaveBeenCalledWith('warming:reported', expect.stringContaining('routes:/products'), 'session');
    expect(storage.set).toHaveBeenCalledWith('warming:report-count', '1', 'session');
  });

  it('never throws even when storage and the reporter explode', () => {
    storage.get.mockImplementation(() => {
      throw new Error('storage gone');
    });
    storage.set.mockImplementation(() => {
      throw new Error('storage gone');
    });
    reportClientError.mockImplementation(() => {
      throw new Error('reporter gone');
    });
    expect(() => reportWarmingFailure(base)).not.toThrow();
  });

  it('treats a corrupt reported-map as empty', () => {
    storage.get.mockImplementation((key: string) =>
      key === 'warming:reported' ? 'not json{{' : null,
    );
    reportWarmingFailure(base);
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });
});
