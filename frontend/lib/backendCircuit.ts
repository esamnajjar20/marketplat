'use client';

/**
 * RESILIENCE-CIRCUIT-01
 *
 * Backend availability circuit breaker for the browser apiClient.
 *
 * Problem: when the Render free-tier backend is cold or struggling, every
 * request hung until its own timeout (20s auth, 32s reads), every caller
 * retried independently, and the app kept hammering the backend with
 * /auth/refresh + poll requests (~20 aborted refreshes in 7 minutes
 * observed in production). The backend never got a chance to warm up,
 * and the UI parked on «الخادم بطيء حالياً» without recovering.
 *
 * Design (classic circuit breaker, client-side, module singleton):
 *   closed    — normal traffic. Consecutive infrastructure failures are
 *               counted; at FAILURE_THRESHOLD the circuit opens.
 *   open      — requests fail fast (no network) for a cooldown window,
 *               so a struggling backend stops receiving load. After the
 *               cooldown the circuit moves to half-open.
 *   half-open — exactly one probe request is allowed through. Success
 *               closes the circuit (backend warm → app self-recovers);
 *               failure re-opens it with a doubled cooldown (capped).
 *
 * Only *infrastructure* failures count: network failures with no HTTP
 * response (DNS, timeout, connection reset) and the cold-start gateway
 * statuses 502/503/504. A 4xx or an ordinary 500 proves the backend is
 * alive and answering, so it resets the circuit. Failures recorded while
 * the device is genuinely offline are ignored — offline has its own
 * dedicated handling everywhere (isDeviceOffline), and a phone in airplane
 * mode must not trip the breaker that would then fail fast after reconnect.
 */

import { isNetworkFailure } from '@/lib/networkErrors';
import { isDeviceOffline } from '@/lib/offlineError';

export type BackendCircuitState = 'closed' | 'open' | 'half-open';

export interface BackendCircuitSnapshot {
  state: BackendCircuitState;
  consecutiveFailures: number;
  cooldownMs: number;
  openedAt: number;
}

/** Consecutive infrastructure failures needed to open the circuit. */
const FAILURE_THRESHOLD = 3;
/** First cooldown after opening; doubles on each failed probe, capped. */
const BASE_COOLDOWN_MS = 10_000;
const MAX_COOLDOWN_MS = 60_000;

let state: BackendCircuitState = 'closed';
let consecutiveFailures = 0;
let openedAt = 0;
let cooldownMs = BASE_COOLDOWN_MS;
let probeInFlight: symbol | null = null;

/** Cold-start statuses shared with lib/retryPolicy.ts's COLD_START_HTTP_STATUSES. */
function isColdStartStatus(status: unknown): boolean {
  return status === 502 || status === 503 || status === 504;
}

/**
 * True when `error` proves the backend did not answer (or a gateway said it
 * is unavailable). False for any application-level HTTP response.
 */
export function isBackendInfraFailure(error: unknown): boolean {
  if (isDeviceOffline() || (error as { code?: unknown } | null)?.code === 'ERR_CANCELED') return false;
  const status = (error as { response?: { status?: unknown } } | null | undefined)
    ?.response?.status;
  if (isColdStartStatus(status)) return true;
  return isNetworkFailure(error);
}

/**
 * Called for every settled request. Any real HTTP response that is not a
 * cold-start status proves the backend is alive and closes the circuit.
 */
export function recordBackendSettled(error: unknown | null, probe?: symbol): void {
  if (probe && probeInFlight !== probe) return;
  if (error == null) {
    recordBackendSuccess();
    return;
  }
  const status = (error as { response?: { status?: unknown } } | null | undefined)
    ?.response?.status;
  if (typeof status === 'number' && !isColdStartStatus(status)) {
    // The backend answered (2xx handled above, 4xx/500 here) — it is alive.
    recordBackendSuccess();
    return;
  }
  if (isBackendInfraFailure(error)) {
    if (state !== 'half-open' || probe) recordBackendFailure(error);
  } else if (probe && probeInFlight === probe) {
    // A cancellation or offline transition is not a failed backend probe.
    probeInFlight = null;
  }
}

export function recordBackendSuccess(): void {
  state = 'closed';
  consecutiveFailures = 0;
  cooldownMs = BASE_COOLDOWN_MS;
  openedAt = 0;
  probeInFlight = null;
}

export function recordBackendFailure(error: unknown): void {
  if (!isBackendInfraFailure(error)) return;
  if (state === 'half-open') {
    // The probe failed: the backend is still down — re-open with a longer
    // cooldown so recovery checks back off instead of stampeding.
    state = 'open';
    probeInFlight = null;
    openedAt = Date.now();
    cooldownMs = Math.min(MAX_COOLDOWN_MS, cooldownMs * 2);
    consecutiveFailures += 1;
    return;
  }
  if (state === 'open') {
    // Fail-fast rejections are not new evidence; only a real network
    // attempt that got through (shouldn't happen while open) would be.
    return;
  }
  consecutiveFailures += 1;
  if (consecutiveFailures >= FAILURE_THRESHOLD) {
    state = 'open';
    openedAt = Date.now();
    cooldownMs = BASE_COOLDOWN_MS;
  }
}

/**
 * Gate called before dispatching a browser request. Returns false when the
 * circuit is open and the request must fail fast without touching the
 * network. In half-open state exactly one probe is admitted at a time.
 */
export function allowBackendRequest(now = Date.now()): boolean | symbol {
  if (typeof window === 'undefined') return true;
  if (state === 'closed') return true;
  if (state === 'open') {
    if (now - openedAt >= cooldownMs) {
      state = 'half-open';
      probeInFlight = null;
    } else {
      return false;
    }
  }
  // half-open: admit a single probe; everything else keeps failing fast.
  if (probeInFlight) return false;
  probeInFlight = Symbol('backend-probe');
  return probeInFlight;
}

export function getBackendCircuitSnapshot(): BackendCircuitSnapshot {
  return { state, consecutiveFailures, cooldownMs, openedAt };
}

/** True while the backend is believed to be cold/struggling: used to widen
 * timeout budgets so a warming instance gets time to answer (instead of the
 * request aborting at 20s and teaching the breaker the backend is down). */
export function isBackendWarmupSuspected(): boolean {
  return state !== 'closed' || consecutiveFailures > 0;
}

export function __resetBackendCircuitForTests(): void {
  state = 'closed';
  consecutiveFailures = 0;
  openedAt = 0;
  cooldownMs = BASE_COOLDOWN_MS;
  probeInFlight = null;
}
