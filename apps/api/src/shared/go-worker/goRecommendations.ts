import { getGoWorkerBaseUrl, getGoWorkerToken } from './goWorkerConfig';

/**
 * Item 12 PR B — Go-first cutover for the five recommendation rails.
 *
 * When GO_WORKER_RECOMMENDATIONS_ENABLED=true, the recommendations
 * service asks the Go aggregator (the same /internal/recommendations/
 * aggregate endpoint the shadow exercises) for the ranked ID list and
 * hydrates the full entities by ID in Go's order, so serialization
 * stays byte-identical to the Express engine. ANY failure — unreachable,
 * timeout, non-OK, malformed payload — throws here and the caller falls
 * back to the Express engine instantly (flag flip or automatic).
 *
 * The serving-path timeout is deliberately much tighter than the
 * shadow's: Go computes a rail in tens of milliseconds, so 3s is already
 * a hang, and falling back to the Express engine beats waiting.
 */
export function isGoRecommendationsEnabled(): boolean {
  return process.env.GO_WORKER_RECOMMENDATIONS_ENABLED?.trim() === 'true';
}

const GO_RECOMMENDATIONS_TIMEOUT_MS = 3_000;

export interface GoRailRequest {
  type: 'ad' | 'product' | 'service' | 'store' | 'provider';
  limit: number;
  city?: string | null;
  userId?: string | null;
  excludeAdId?: string;
  excludeProductId?: string;
  excludeServiceListingId?: string;
  excludeStoreId?: string;
  serviceTypeId?: string;
  lat?: number;
  lng?: number;
}

export async function fetchGoRecommendationIds(request: GoRailRequest): Promise<string[]> {
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    throw new Error('Go worker URL/token missing');
  }
  const response = await fetch(`${baseUrl}/internal/recommendations/aggregate`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      type: request.type,
      limit: request.limit,
      city: request.city ?? '',
      userId: request.userId ?? '',
      excludeAdId: request.excludeAdId ?? '',
      excludeProductId: request.excludeProductId ?? '',
      excludeServiceListingId: request.excludeServiceListingId ?? '',
      excludeStoreId: request.excludeStoreId ?? '',
      serviceTypeId: request.serviceTypeId ?? '',
      lat: request.lat ?? null,
      lng: request.lng ?? null,
    }),
    signal: AbortSignal.timeout(GO_RECOMMENDATIONS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Go aggregate rejected: ${response.status}`);
  }
  const body = (await response.json()) as { ids?: unknown };
  if (!Array.isArray(body.ids) || !body.ids.every(id => typeof id === 'string')) {
    throw new Error('Go aggregate returned an invalid payload');
  }
  return body.ids as string[];
}
