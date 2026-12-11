/**
 * Single source of truth for the PWA cache version used by TypeScript modules.
 *
 * VISUAL-BATCH3-SW: the version is derived from the build —
 * scripts/generate-build-id.mts writes NEXT_PUBLIC_SW_CACHE_VERSION into
 * .env.production.local and rewrites public/sw.js's CACHE_VERSION to the same
 * numeric `v<build-ms>` before every build, so every deploy invalidates old
 * caches automatically. The 'v98' below is only the pre-build fallback that
 * keeps the source tree and the cacheVersionSync guard test consistent.
 * It MUST stay numeric: public/sw.js parses versions with /v(\d+)/ in its
 * cache-migration paths.
 *
 * public/sw.js is a classic service-worker script (not an ES module) and
 * cannot import this file — the build script is what keeps the two in sync.
 */
export const SW_CACHE_VERSION = process.env.NEXT_PUBLIC_SW_CACHE_VERSION ?? 'v98';

export const STATIC_CACHE_NAME = `market-static-${SW_CACHE_VERSION}`;
export const CORE_CACHE_NAME = `market-core-${SW_CACHE_VERSION}`;
export const USER_DATA_CACHE_PREFIX = `market-user-data-${SW_CACHE_VERSION}-`;

/** Per-user cache partition. The user id is encoded because Cache Storage names are plain strings. */
export function userDataCacheName(userId: string): string {
  return `${USER_DATA_CACHE_PREFIX}${encodeURIComponent(userId)}`;
}

/** Legacy/static name retained only for migration imports; new user data must use userDataCacheName(). */
export const USER_DATA_CACHE_NAME = `${USER_DATA_CACHE_PREFIX}legacy`;
export const PERSONAL_SHELL_CACHE_NAME = `market-personal-shell-${SW_CACHE_VERSION}`;
export const API_CACHE_NAME = `market-api-${SW_CACHE_VERSION}`;
export const IMAGE_CACHE_NAME = `market-images-${SW_CACHE_VERSION}`;
