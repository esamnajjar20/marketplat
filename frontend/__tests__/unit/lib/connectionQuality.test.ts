/**
 * __tests__/unit/lib/connectionQuality.test.ts
 * The module keeps module-level samples/failure state — each test group
 * re-imports a fresh copy via resetModules for isolation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const observability = vi.hoisted(() => ({
  recordConnectionSnapshot: vi.fn(),
  recordRequestCompleted: vi.fn(),
  recordRequestStarted: vi.fn(),
  getNetworkObservabilitySnapshot: vi.fn(),
  subscribeNetworkObservability: vi.fn(),
}));
vi.mock('@/lib/networkObservability', () => observability);

const isDeviceOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline }));

type CQ = typeof import('@/lib/connectionQuality');

const fresh = async (): Promise<CQ> => {
  vi.resetModules();
  return import('@/lib/connectionQuality');
};

describe('connectionQuality', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isDeviceOffline.mockReturnValue(false);
    vi.stubGlobal('navigator', {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is unknown with no samples and no Network Information API', async () => {
    const mod = await fresh();
    expect(mod.getConnectionQuality()).toBe('unknown');
    expect(mod.getAverageRequestMs()).toBeNull();
  });

  it('is offline whenever the device reports offline, regardless of samples', async () => {
    const mod = await fresh();
    mod.recordRequestTiming(120);
    isDeviceOffline.mockReturnValue(true);
    expect(mod.getConnectionQuality()).toBe('offline');
    expect(mod.isConnectivitySuspect()).toBe(false);
  });

  it('averages the last 5 real-network samples and drops sub-80ms cache hits', async () => {
    const mod = await fresh();
    for (const ms of [10, 2000, 2000, 2000, 2000, 2000]) mod.recordRequestTiming(ms);
    // 10ms dropped as a cache hit; window keeps the last five 2000s
    expect(mod.getAverageRequestMs()).toBe(2000);
    expect(mod.getConnectionQuality()).toBe('slow');
    expect(observability.recordRequestCompleted).toHaveBeenCalledWith(10, true);
  });

  it('is fast when the average real RTT is under 1s', async () => {
    const mod = await fresh();
    mod.recordRequestTiming(300);
    expect(mod.getConnectionQuality()).toBe('fast');
  });

  it('ignores non-finite and negative timings', async () => {
    const mod = await fresh();
    mod.recordRequestTiming(NaN);
    mod.recordRequestTiming(-5);
    expect(mod.getAverageRequestMs()).toBeNull();
    expect(observability.recordRequestCompleted).not.toHaveBeenCalled();
  });

  it('falls back to the Network Information API effectiveType', async () => {
    const mod = await fresh();
    vi.stubGlobal('navigator', { connection: { effectiveType: '3g', downlink: 1.5, rtt: 400 } });
    expect(mod.getConnectionQuality()).toBe('slow');
    vi.stubGlobal('navigator', { connection: { effectiveType: '4g' } });
    expect(mod.getConnectionQuality()).toBe('fast');
  });

  it('records an observability snapshot with the resolved tier', async () => {
    const mod = await fresh();
    vi.stubGlobal('navigator', { connection: { effectiveType: '2g', downlink: 0.3, rtt: 900, saveData: true } });
    mod.getConnectionQuality();
    expect(observability.recordConnectionSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ tier: 'slow', effectiveType: '2g', saveData: true }),
    );
  });

  it('flags suspect connectivity after 3 recent failures and clears on success', async () => {
    const mod = await fresh();
    const listener = vi.fn();
    mod.subscribeConnectionQuality(listener);

    mod.recordRequestFailure();
    mod.recordRequestFailure();
    expect(mod.isConnectivitySuspect()).toBe(false);
    expect(mod.shouldPauseWarming()).toBe(false);

    mod.recordRequestFailure();
    expect(mod.isConnectivitySuspect()).toBe(true);
    expect(mod.shouldPauseWarming()).toBe(true);
    expect(mod.getConsecutiveFailures()).toBe(3);

    const callsBeforeSuccess = listener.mock.calls.length;
    mod.recordRequestSuccess();
    expect(mod.isConnectivitySuspect()).toBe(false);
    // a suspect->clear transition notifies immediately so the banner clears
    expect(listener.mock.calls.length).toBeGreaterThan(callsBeforeSuccess);
  });

  it('ignores non-network failure types for the suspect streak', async () => {
    const mod = await fresh();
    mod.recordRequestFailure(0, 'http-4xx' as never);
    mod.recordRequestFailure(0, 'http-4xx' as never);
    mod.recordRequestFailure(0, 'http-4xx' as never);
    expect(mod.getConsecutiveFailures()).toBe(0);
    expect(mod.isConnectivitySuspect()).toBe(false);
  });

  it('a stale failure streak outside the 2-minute window no longer counts', async () => {
    vi.useFakeTimers();
    const mod = await fresh();
    mod.recordRequestFailure();
    mod.recordRequestFailure();
    mod.recordRequestFailure();
    const past = Date.now() - mod.SUSPECT_WINDOW_MS - 1;
    expect(mod.isConnectivitySuspect(past + 2 * mod.SUSPECT_WINDOW_MS)).toBe(true);
    vi.advanceTimersByTime(mod.SUSPECT_WINDOW_MS + 1);
    expect(mod.isConnectivitySuspect()).toBe(false);
    vi.useRealTimers();
  });

  it('a measured sample clears the failure streak', async () => {
    const mod = await fresh();
    mod.recordRequestFailure();
    mod.recordRequestFailure();
    mod.recordRequestFailure();
    mod.recordRequestTiming(500);
    expect(mod.getConsecutiveFailures()).toBe(0);
  });

  it('notifies subscribers and survives a throwing listener; unsubscribe works', async () => {
    const mod = await fresh();
    const ok = vi.fn();
    const bad = vi.fn(() => {
      throw new Error('listener broke');
    });
    const unsub = mod.subscribeConnectionQuality(bad);
    mod.subscribeConnectionQuality(ok);
    mod.recordRequestTiming(500);
    expect(bad).toHaveBeenCalled();
    expect(ok).toHaveBeenCalled();
    unsub();
    ok.mockClear();
    mod.recordRequestTiming(600);
    expect(ok).toHaveBeenCalled();
    expect(bad).toHaveBeenCalledTimes(1);
  });

  it('labels each quality in Arabic', async () => {
    const mod = await fresh();
    expect(mod.connectionQualityLabel('fast')).toBe('اتصال ممتاز');
    expect(mod.connectionQualityLabel('slow')).toBe('اتصال بطيء');
    expect(mod.connectionQualityLabel('offline')).toBe('لا يوجد اتصال');
    expect(mod.connectionQualityLabel('unknown')).toBe('جاري قياس الاتصال…');
  });

  it('estimates and formats the sync ETA with a 5s floor and clamped per-item cost', async () => {
    const mod = await fresh();
    expect(mod.estimateSyncSeconds(0)).toBe(0);
    expect(mod.formatSyncEta(0)).toBe('');

    // no samples: 1.5s/item default
    expect(mod.estimateSyncSeconds(10)).toBe(Math.round(10 * 1.5 + 5));

    // very fast samples clamp to 0.8s/item
    mod.recordRequestTiming(100);
    expect(mod.estimateSyncSeconds(1)).toBe(Math.max(5, Math.round(0.8 + 5)));

    // very slow samples clamp to 8s/item
    const mod2 = await fresh();
    mod2.recordRequestTiming(60_000);
    expect(mod2.estimateSyncSeconds(3)).toBe(Math.round(3 * 8 + 5));

    expect(mod2.formatSyncEta(2)).toMatch(/^~\d+ ثانية$/);
    const mod3 = await fresh();
    mod3.recordRequestTiming(60_000);
    expect(mod3.formatSyncEta(20)).toMatch(/^~\d+ دقيقة$/);
  });
});
