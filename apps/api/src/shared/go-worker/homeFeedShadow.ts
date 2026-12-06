import { logger } from '../observability/logger';
import { getGoWorkerBaseUrl, getGoWorkerToken } from './goWorkerConfig';
import { compareRailIds, type ShadowCompareResult } from './recommendationsShadow';

/**
 * Item 13 PR A — shadow mode for the /home/feed recommendation rails.
 *
 * When GO_WORKER_HOME_FEED_SHADOW=true, the home feed fires this AFTER the
 * feed payload is built: the Go home-feed handler
 * (POST /internal/home/feed-rails) recomputes all five rails (ads,
 * products, services at the pool limit; stores, providers at their rail
 * limits) and the ordered-ID comparison per rail plus both sides' timings
 * are logged. The user's response is never affected — the Go result is
 * compared, not served. Cutover is a later PR behind its own flag, only
 * after shadow logs are clean.
 *
 * Read per call on purpose, same convention as goWorkerConfig.ts: tests
 * and runtime flag flips must not be frozen at module load.
 */
export function isHomeFeedShadowEnabled(): boolean {
  return process.env.GO_WORKER_HOME_FEED_SHADOW?.trim() === 'true';
}

type RailName = 'ads' | 'products' | 'services' | 'stores' | 'providers';

interface GoHomeFeedResponse {
  ads?: { ids?: unknown } | null;
  products?: { ids?: unknown } | null;
  services?: { ids?: unknown } | null;
  stores?: { ids?: unknown } | null;
  providers?: { ids?: unknown } | null;
  durationMs?: unknown;
}

function extractIds(rail: { ids?: unknown } | null | undefined): string[] | null {
  if (rail === null) return null; // Go rail failed (settle parity)
  if (!rail || !Array.isArray(rail.ids)) return null;
  return rail.ids.filter((id): id is string => typeof id === 'string');
}

/**
 * Fire-and-forget shadow comparison for the home feed. Never throws, never
 * blocks the response: the caller launches it after the feed payload is
 * built and does not await it (same posture as runRecommendationsShadow).
 * Cache status is logged because a served-from-cache feed may legitimately
 * differ from freshly computed Go rails.
 */
export async function runHomeFeedShadow(input: {
  userId: string | null;
  city: string | null;
  perType: number;
  storeLimit: number;
  providerLimit: number;
  served: Record<RailName, string[]>;
  cacheStatus: string;
  expressDurationMs?: number;
}): Promise<void> {
  if (!isHomeFeedShadowEnabled()) return;
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    logger.warn('[home-feed-shadow] enabled but Go worker URL/token missing');
    return;
  }
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/internal/home/feed-rails`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        userId: input.userId ?? '',
        city: input.city ?? '',
        perType: input.perType,
        storeLimit: input.storeLimit,
        providerLimit: input.providerLimit,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      logger.warn('[home-feed-shadow] Go feed-rails rejected', { status: response.status });
      return;
    }
    const body = (await response.json()) as GoHomeFeedResponse;
    const goRails: Record<RailName, string[] | null> = {
      ads: extractIds(body.ads),
      products: extractIds(body.products),
      services: extractIds(body.services),
      stores: extractIds(body.stores),
      providers: extractIds(body.providers),
    };
    const comparisons: Partial<Record<RailName, ShadowCompareResult | 'go-rail-null'>> = {};
    for (const rail of Object.keys(goRails) as RailName[]) {
      const goIds = goRails[rail];
      comparisons[rail] = goIds === null ? 'go-rail-null' : compareRailIds(input.served[rail], goIds);
    }
    logger.info('[home-feed-shadow] comparison', {
      ...comparisons,
      userId: input.userId,
      city: input.city,
      cacheStatus: input.cacheStatus,
      shadowRoundTripMs: Date.now() - started,
      goDurationMs: typeof body.durationMs === 'number' ? body.durationMs : null,
      expressDurationMs: input.expressDurationMs ?? null,
    });
  } catch (error) {
    logger.warn('[home-feed-shadow] Go feed-rails unreachable', { error });
  }
}
