import { logger } from '../observability/logger';
import { getGoWorkerBaseUrl, getGoWorkerToken } from './goWorkerConfig';

/**
 * Item 12 PR A — shadow mode for the AD recommendation rail.
 *
 * When GO_WORKER_RECOMMENDATIONS_SHADOW=true, the controller fires this
 * AFTER the Express rail has been served: the Go aggregator
 * (POST /internal/recommendations/aggregate) recomputes the same rail,
 * and the ordered-ID comparison plus both sides' timings are logged.
 * The user's response is never affected — the Go result is compared,
 * not served. Cutover (Go actually answering) is PR B behind
 * GO_WORKER_RECOMMENDATIONS_ENABLED, only after shadow logs are clean.
 *
 * Read per call on purpose, same convention as goWorkerConfig.ts: tests
 * and runtime flag flips must not be frozen at module load.
 */
export function isRecommendationsShadowEnabled(): boolean {
  return process.env.GO_WORKER_RECOMMENDATIONS_SHADOW?.trim() === 'true';
}

export interface ShadowCompareResult {
  sameOrder: boolean;
  /** Jaccard overlap of the two ID sets, 1 when both are empty. */
  overlapRatio: number;
  /** Longest shared prefix — the part of the shelf every caller sees. */
  sharedPrefix: number;
  expressCount: number;
  goCount: number;
}

export function compareRailIds(expressIds: string[], goIds: string[]): ShadowCompareResult {
  const goSet = new Set(goIds);
  const expressSet = new Set(expressIds);
  const intersection = expressIds.filter(id => goSet.has(id)).length;
  const union = new Set([...expressIds, ...goIds]).size;
  let sharedPrefix = 0;
  while (
    sharedPrefix < expressIds.length &&
    sharedPrefix < goIds.length &&
    expressIds[sharedPrefix] === goIds[sharedPrefix]
  ) {
    sharedPrefix += 1;
  }
  return {
    sameOrder:
      expressIds.length === goIds.length && expressIds.every((id, i) => goIds[i] === id),
    overlapRatio: union === 0 ? 1 : intersection / union,
    sharedPrefix,
    expressCount: expressSet.size,
    goCount: goIds.length,
  };
}

interface ShadowRequest {
  type?: string;
  limit: number;
  city?: string | null;
  excludeAdId?: string;
  excludeProductId?: string;
  excludeServiceListingId?: string;
  excludeStoreId?: string;
  serviceTypeId?: string;
  lat?: number;
  lng?: number;
  userId?: string | null;
}

interface GoAggregateResponse {
  ids?: unknown;
  durationMs?: unknown;
  stageMs?: unknown;
  signalCount?: unknown;
}

/**
 * Fire-and-forget shadow comparison. Never throws, never blocks the
 * response: the caller launches it after res.json() and does not await
 * it (same posture as analytics fire-and-forget writes). Cache status is
 * logged because a served-from-cache rail may legitimately differ from a
 * freshly computed Go rail.
 */
export async function runRecommendationsShadow(input: {
  request: ShadowRequest;
  servedIds: string[];
  cacheStatus: string;
  expressDurationMs?: number;
}): Promise<void> {
  if (!isRecommendationsShadowEnabled()) return;
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    logger.warn('[recommendations-shadow] enabled but Go worker URL/token missing');
    return;
  }
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/internal/recommendations/aggregate`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        type: input.request.type ?? '',
        limit: input.request.limit,
        city: input.request.city ?? '',
        userId: input.request.userId ?? '',
        excludeAdId: input.request.excludeAdId ?? '',
        excludeProductId: input.request.excludeProductId ?? '',
        excludeServiceListingId: input.request.excludeServiceListingId ?? '',
        excludeStoreId: input.request.excludeStoreId ?? '',
        serviceTypeId: input.request.serviceTypeId ?? '',
        lat: input.request.lat ?? null,
        lng: input.request.lng ?? null,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      logger.warn('[recommendations-shadow] Go aggregate rejected', { status: response.status });
      return;
    }
    const body = (await response.json()) as GoAggregateResponse;
    const goIds = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === 'string')
      : null;
    if (!goIds) {
      logger.warn('[recommendations-shadow] Go aggregate returned an invalid payload');
      return;
    }
    const comparison = compareRailIds(input.servedIds, goIds);
    logger.info('[recommendations-shadow] comparison', {
      type: input.request.type || 'ad',
      ...comparison,
      cacheStatus: input.cacheStatus,
      shadowRoundTripMs: Date.now() - started,
      goDurationMs: typeof body.durationMs === 'number' ? body.durationMs : null,
      goStageMs: body.stageMs ?? null,
      goSignalCount: typeof body.signalCount === 'number' ? body.signalCount : null,
      expressDurationMs: input.expressDurationMs ?? null,
    });
  } catch (error) {
    logger.warn('[recommendations-shadow] Go aggregate unreachable', { error });
  }
}
