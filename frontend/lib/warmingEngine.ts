'use client';

import { getNetworkPolicy } from './networkPolicy';
import { getWarmingMode } from './warmingPreferences';
import { getWarmingPlan } from './offlineWarmingPlanner';
import { getWarmingBudget, type WarmingBudget } from './warmingBudget';
import { getWarmingJob, type WarmingJobId } from './warmingRegistry';
import { recordWarmingJob } from './warmingTelemetry';
import { WarmingPriorityQueue } from './warmingPriorityQueue';
import { beginWarmingRuntimeBudget, getWarmingRuntimeBudgetState } from './warmingRuntimeBudget';
import { getBackgroundWarmingBudget, shouldPauseBackgroundWarming } from './offlineStoragePressure';
import { warmRouteShellsAtomic, warmPersonalShellsAtomic } from './offlineRouteShells';
import { isDeviceOffline } from '@/lib/offlineError';

export interface WarmingEngineOptions {
  authenticated: boolean;
  force?: boolean;
}

export interface WarmingEngineResult {
  ran: boolean;
  completed: WarmingJobId[];
  skipped: WarmingJobId[];
  budget: WarmingBudget;
}

// A live network downgrade should stop optional background work rather than
// let a plan created on a better connection keep consuming bandwidth.
function estimateFits(
  budget: WarmingBudget,
  used: { requests: number; bytes: number; durationMs: number },
  job: ReturnType<typeof getWarmingJob>,
): boolean {
  // Duration is a real admission budget: optional background work must not
  // monopolize a weak link beyond the pass deadline.
  return (
    used.requests + job.cost.requests <= budget.maxRequests &&
    used.bytes + job.cost.bytes <= budget.maxBytes &&
    used.durationMs + job.cost.durationMs <= budget.maxDurationMs
  );
}

/**
 * Unified client warming executor. Page shells ONLY: public lists, user records
 * and thumbnails are never pre-fetched — they are cached when the user opens them.
 * Existing phase implementations keep their
 * own atomicity/freshness/locks; this layer owns ordering, admission and the
 * global pass budget.
 */
export async function runWarmingEngine(options: WarmingEngineOptions): Promise<WarmingEngineResult> {
  const policy = getNetworkPolicy();
  const mode = getWarmingMode();
  const plan = getWarmingPlan();
  const budget = getWarmingBudget(policy, mode === 'full' ? 'full' : 'fast');
  const completed: WarmingJobId[] = [];
  const skipped: WarmingJobId[] = [];

  if (mode === 'off' || plan.tier === 'none' || budget.maxConcurrency === 0) {
    return { ran: false, completed, skipped: [], budget };
  }

  const queue = new WarmingPriorityQueue();
  const jobs: Array<[WarmingJobId, () => Promise<void>]> = [
    ['public-routes', () => warmRouteShellsAtomic(options.force === true)],
  ];
  if (options.authenticated) {
    jobs.push(['personal-routes', () => warmPersonalShellsAtomic(options.force === true)]);
  }

  for (const [id, run] of jobs) {
    const job = getWarmingJob(id);
    if (job.requiresAuth && !options.authenticated) continue;
    queue.enqueue({ job, run });
  }

  const used = { requests: 0, bytes: 0, durationMs: 0 };
  const endRuntimeBudget = beginWarmingRuntimeBudget(budget);
  try {
  const items = queue.drain();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    // Array indexing is possibly undefined with noUncheckedIndexedAccess.
    // A missing queue entry is not a runnable job and must not be dereferenced.
    if (!item) continue;

    // Network/storage can change while a pass is running. Re-check before each
    // phase so a sudden drop to offline/Save-Data or critical quota pressure
    // cannot cause the rest of the background queue to continue blindly.
    const livePolicy = getNetworkPolicy();
    // A normal policy fluctuation (for example fast -> normal after the
    // first connection sample) should shrink this pass, not cancel every job.
    // The effective budget is the stricter of the initial and current policy.
    const liveBudget = getWarmingBudget(livePolicy, mode === 'full' ? 'full' : 'fast');
    const effectiveBudget: WarmingBudget = {
      ...budget,
      maxRequests: Math.min(budget.maxRequests, liveBudget.maxRequests),
      maxBytes: Math.min(budget.maxBytes, liveBudget.maxBytes),
      maxDurationMs: Math.min(budget.maxDurationMs, liveBudget.maxDurationMs),
      maxConcurrency: Math.min(budget.maxConcurrency, liveBudget.maxConcurrency),
      maxRouteCount: Math.min(budget.maxRouteCount, liveBudget.maxRouteCount),
      maxPersonalRouteCount: Math.min(budget.maxPersonalRouteCount, liveBudget.maxPersonalRouteCount),
      allowImages: budget.allowImages && liveBudget.allowImages,
    };
    const networkUnavailable =
      (isDeviceOffline()) ||
      livePolicy.tier === 'offline' ||
      livePolicy.saveData ||
      !livePolicy.allowBackgroundWarming ||
      effectiveBudget.maxConcurrency === 0;
    const storageCritical = !options.force && (await shouldPauseBackgroundWarming());
    const liveStorageBudget = options.force ? 'full' : await getBackgroundWarmingBudget();
    if (networkUnavailable || storageCritical || liveStorageBudget === 'paused') {
      skipped.push(...items.slice(index).map((remaining) => remaining.job.id));
      break;
    }
    if (liveStorageBudget === 'public-only' && item.job.requiresAuth) {
      skipped.push(item.job.id);
      continue;
    }

    if (!estimateFits(effectiveBudget, used, item.job)) {
      skipped.push(item.job.id);
      continue;
    }
    const startedAt = Date.now();
    const runtimeBefore = getWarmingRuntimeBudgetState();
    let ok = false;
    let failure: unknown;
    try {
      await item.run();
      // A job that ran without throwing is considered successful — even if it
      // made zero network requests (e.g. everything was cached, or the phase
      // legitimately had nothing to do).
      ok = true;
      completed.push(item.job.id);
    } catch (error) {
      // Warming is strictly best-effort. One broken phase must never prevent
      // lower-priority safety work from running on the same pass.
      failure = error;
    } finally {
      const runtimeAfter = getWarmingRuntimeBudgetState();
      // Consume only the *actual* requests/bytes the phase spent, not the
      // pre-estimated job cost. Otherwise a no-op or failed phase would
      // exhaust the pass budget and skip every lower-priority job.
      const actualRequests = (runtimeBefore && runtimeAfter)
        ? Math.max(0, runtimeAfter.requests - runtimeBefore.requests)
        : (ok ? item.job.cost.requests : 0);
      const actualBytes = (runtimeBefore && runtimeAfter)
        ? Math.max(0, runtimeAfter.bytes - runtimeBefore.bytes)
        : (ok ? item.job.cost.bytes : 0);
      const durationMs = Math.max(item.job.cost.durationMs, Date.now() - startedAt);
      used.requests += actualRequests;
      used.bytes += actualBytes;
      // Budget accounting uses the ESTIMATED cost so a slow job cannot
      // starve every lower-priority job behind it. Actual duration is
      // still recorded below for telemetry.
      used.durationMs += durationMs;
      recordWarmingJob({
        id: item.job.id,
        ok,
        requests: actualRequests,
        bytes: actualBytes,
        durationMs,
        source: 'estimated',
      });
    }
    if (!ok) {
      console.warn('[warming-engine] job failed:', item.job.id, failure);
    }
    // A phase already in flight cannot be preempted safely, but no subsequent
    // optional phase may start after the actual wall-clock budget is exhausted.
    if (used.durationMs >= effectiveBudget.maxDurationMs) {
      skipped.push(...items.slice(index + 1).map((remaining) => remaining.job.id));
      break;
    }
  }

  } finally {
    endRuntimeBudget();
  }

  return { ran: completed.length > 0, completed, skipped, budget };
}
