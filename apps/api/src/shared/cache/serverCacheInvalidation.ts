import {
  bumpAdsCacheVersion,
  bumpAdsCacheVersionAndHome,
} from '../../modules/classifieds/ads/ads.cache.keys';
import type { AdEdgeContext } from './edgePurge';
import {
  ALL_PUBLIC_LIST_NAMESPACES,
  bumpPublicListCache,
  hidePublicEntities,
  type PublicListNamespace,
} from './publicListCache';
import { invalidateHomeCache } from '../../modules/discovery/home/home.cache.keys';

/**
 * Single server-side entry point for public cache invalidation (cache report §5-B).
 *
 * It is a thin facade over the existing, tested primitives — it adds no new
 * invalidation logic, so behaviour is identical to calling them directly:
 *
 *   soft  -> the entity stays visible (edit): stale served once, refreshed in background.
 *   hard  -> the entity must disappear NOW (delete/block/status change): generation
 *            bump + the homepage (which embeds these lists) + the edge purge.
 *
 * Ordering rules live here as data (INVALIDATION_DEPENDENTS) instead of being
 * re-implemented at each call site:
 *   lists/ads (hard) -> home -> recommendations
 * A hard invalidation of any list domain always runs the dependents AFTER the
 * source generation moved (the homepage rebuild reads through the list caches),
 * and the durable outbox retry path expands the same chain from data
 * (see withHomeInvalidationDependents in home.cache.keys.ts).
 *
 * New code must call invalidateCache(); the cache audit
 * (tools/audit-cache-policy.mjs) rejects new direct imports of the primitives.
 */
export type InvalidatableDomain = 'ads' | 'home' | PublicListNamespace;
export type InvalidationStrength = 'soft' | 'hard';

export interface InvalidateCacheOptions {
  /** Default 'hard': when unsure, hiding is the safe direction. */
  strength?: InvalidationStrength;
  /** Ads only: lets the edge purge target the changed ad/city instead of everything. */
  edge?: AdEdgeContext;
}

/** Documentation-as-data: which domains a HARD invalidation of the key also moves, in order. */
export const INVALIDATION_DEPENDENTS: Readonly<Record<InvalidatableDomain, readonly string[]>> = {
  ads: ['home', 'recommendations'],
  stores: ['home', 'recommendations'],
  products: ['home', 'recommendations'],
  'service-listings': ['home', 'recommendations'],
  'service-providers': ['home', 'recommendations'],
  home: ['recommendations'],
};

const isListNamespace = (domain: InvalidatableDomain): domain is PublicListNamespace =>
  (ALL_PUBLIC_LIST_NAMESPACES as readonly string[]).includes(domain);

/**
 * Invalidates one or more cache domains. Never throws (the primitives are best-effort
 * and persist failures to the outbox). List namespaces passed together are invalidated
 * in ONE hidePublicEntities call so a failed bump retries the whole sibling set and the
 * homepage is only rebuilt after every namespace was confirmed.
 */
export async function invalidateCache(
  domains: InvalidatableDomain | readonly InvalidatableDomain[],
  options: InvalidateCacheOptions = {}
): Promise<void> {
  const { strength = 'hard', edge } = options;
  const unique = [
    ...new Set(Array.isArray(domains) ? domains : [domains]),
  ] as InvalidatableDomain[];

  const lists = unique.filter(isListNamespace);
  const wantsAds = unique.includes('ads');
  const wantsHome = unique.includes('home');

  if (wantsAds) {
    if (strength === 'hard') await bumpAdsCacheVersionAndHome(edge);
    else await bumpAdsCacheVersion(edge);
  }
  if (lists.length > 0) {
    if (strength === 'hard') await hidePublicEntities(...lists);
    else await bumpPublicListCache(...lists);
  }
  // Explicit home invalidation only when nothing above already did it (hard paths do).
  if (wantsHome && !(strength === 'hard' && (wantsAds || lists.length > 0))) {
    await invalidateHomeCache();
  }
}
