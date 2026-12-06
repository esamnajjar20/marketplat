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

/**
 * Item 13 PR B — Go-first cutover for the /home/feed rails.
 *
 * When GO_WORKER_HOME_FEED_ENABLED=true, home-feed.service.ts asks the
 * Go feed-rails handler (the same endpoint the item-13 shadow
 * exercises) for all five rails' ranked IDs and hydrates by ID in Go's
 * order. A null rail on Go's side mirrors a failed Express settle() and
 * makes this throw, so the feed falls back to the Express fan-out
 * instantly. Rollback: flip the env flag off.
 */
export function isGoHomeFeedEnabled(): boolean {
  return process.env.GO_WORKER_HOME_FEED_ENABLED?.trim() === 'true';
}

export interface GoHomeFeedRails {
  ads: string[];
  products: string[];
  services: string[];
  stores: string[];
  providers: string[];
}

function requireIds(rail: { ids?: unknown } | null | undefined, name: string): string[] {
  if (rail === null || rail === undefined) {
    // Go settle parity: a failed rail must fall back, not serve empty.
    throw new Error(`Go feed-rails: ${name} rail failed`);
  }
  if (!Array.isArray(rail.ids) || !rail.ids.every(id => typeof id === 'string')) {
    throw new Error(`Go feed-rails: ${name} rail malformed`);
  }
  return rail.ids as string[];
}

export async function fetchGoHomeFeedRails(input: {
  userId: string | null;
  city: string | null;
  perType: number;
  storeLimit: number;
  providerLimit: number;
}): Promise<GoHomeFeedRails> {
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    throw new Error('Go worker URL/token missing');
  }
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
    signal: AbortSignal.timeout(GO_RECOMMENDATIONS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Go feed-rails rejected: ${response.status}`);
  }
  const body = (await response.json()) as Record<string, { ids?: unknown } | null>;
  return {
    ads: requireIds(body.ads, 'ads'),
    products: requireIds(body.products, 'products'),
    services: requireIds(body.services, 'services'),
    stores: requireIds(body.stores, 'stores'),
    providers: requireIds(body.providers, 'providers'),
  };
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
