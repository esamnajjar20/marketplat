/**
 * __tests__/unit/lib/backendCircuit.test.ts
 *
 * RESILIENCE-CIRCUIT-01: the client-side circuit breaker that stops the
 * app from hammering a cold/struggling backend with hanging requests
 * (the audit's "retry storm": ~20 aborted /auth/refresh calls in 7 min).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HttpError } from '@/lib/httpTransport';
import {
  allowBackendRequest,
  getBackendCircuitSnapshot,
  isBackendWarmupSuspected,
  recordBackendSettled,
  recordBackendFailure,
  recordBackendSuccess,
  __resetBackendCircuitForTests,
} from '@/lib/backendCircuit';

function networkError(): HttpError {
  return new HttpError('Network Error', { code: 'ERR_NETWORK' });
}
function timeoutError(): HttpError {
  return new HttpError('timeout of 20000ms exceeded', { code: 'ECONNABORTED' });
}
function httpError(status: number): HttpError {
  return new HttpError(`Request failed with status code ${status}`, {
    code: status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    status,
    response: { status, statusText: '', data: undefined, headers: {} },
  });
}

beforeEach(() => {
  __resetBackendCircuitForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('backendCircuit — opening', () => {
  it('stays closed below the failure threshold', () => {
    recordBackendFailure(networkError());
    recordBackendFailure(timeoutError());
    expect(getBackendCircuitSnapshot().state).toBe('closed');
    expect(allowBackendRequest()).toBe(true);
  });

  it('opens after 3 consecutive infrastructure failures and fails fast', () => {
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    expect(getBackendCircuitSnapshot().state).toBe('open');
    expect(allowBackendRequest()).toBe(false);
  });

  it('counts 502/503/504 as infrastructure failures', () => {
    recordBackendSettled(httpError(502));
    recordBackendSettled(httpError(503));
    recordBackendSettled(httpError(504));
    expect(getBackendCircuitSnapshot().state).toBe('open');
  });

  it('does not count failures while the device is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    expect(getBackendCircuitSnapshot().state).toBe('closed');
  });

  it('any answered request (4xx, 500, success) resets the failure count', () => {
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    recordBackendSettled(httpError(401)); // backend answered — it is alive
    recordBackendFailure(networkError());
    recordBackendFailure(networkError());
    expect(getBackendCircuitSnapshot().state).toBe('closed');
    recordBackendSettled(httpError(500));
    expect(getBackendCircuitSnapshot().consecutiveFailures).toBe(0);
    recordBackendSettled(null);
    expect(getBackendCircuitSnapshot().state).toBe('closed');
  });
});

describe('backendCircuit — half-open probe and recovery', () => {
  it('admits exactly one probe after the cooldown', () => {
    vi.useFakeTimers();
    try {
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      expect(allowBackendRequest()).toBe(false);
      // Not yet: cooldown is 10s.
      vi.advanceTimersByTime(9_999);
      expect(allowBackendRequest()).toBe(false);
      vi.advanceTimersByTime(2);
      // Half-open: one probe admitted, the concurrent second is not.
      expect(typeof allowBackendRequest()).toBe('symbol');
      expect(allowBackendRequest()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a late failure from before the probe, and releases a canceled probe', () => {
    for (let i = 0; i < 3; i++) recordBackendSettled(networkError());
    const now = getBackendCircuitSnapshot().openedAt + 10_001;
    const probe = allowBackendRequest(now) as symbol;
    recordBackendSettled(networkError());
    expect(allowBackendRequest(now)).toBe(false);
    recordBackendSettled(new HttpError('canceled', { code: 'ERR_CANCELED' }), probe);
    expect(typeof allowBackendRequest(now)).toBe('symbol');
  });

  it('closes on a successful probe (backend warm → self-recovery)', () => {
    vi.useFakeTimers();
    try {
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      vi.advanceTimersByTime(10_001);
      const probe = allowBackendRequest() as symbol;
      recordBackendSettled(null, probe);
      expect(getBackendCircuitSnapshot().state).toBe('closed');
      expect(allowBackendRequest()).toBe(true);
      expect(isBackendWarmupSuspected()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-opens with a doubled cooldown when the probe fails', () => {
    vi.useFakeTimers();
    try {
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      recordBackendFailure(networkError());
      vi.advanceTimersByTime(10_001);
      const probe = allowBackendRequest() as symbol;
      recordBackendSettled(timeoutError(), probe);
      const snapshot = getBackendCircuitSnapshot();
      expect(snapshot.state).toBe('open');
      expect(snapshot.cooldownMs).toBe(20_000);
      // 10s no longer suffices; 20s does.
      vi.advanceTimersByTime(10_001);
      expect(allowBackendRequest()).toBe(false);
      vi.advanceTimersByTime(10_001);
      expect(typeof allowBackendRequest()).toBe('symbol');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('backendCircuit — warmup signal', () => {
  it('reports warmup suspicion after a single infrastructure failure', () => {
    expect(isBackendWarmupSuspected()).toBe(false);
    recordBackendFailure(timeoutError());
    expect(isBackendWarmupSuspected()).toBe(true);
    recordBackendSuccess();
    expect(isBackendWarmupSuspected()).toBe(false);
  });
});
