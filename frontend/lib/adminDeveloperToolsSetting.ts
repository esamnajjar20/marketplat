import { adminApi, type DeveloperToolsSetting } from '@/api/admin.api';
import { useAuthStore } from '@/store/auth.store';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '@/lib/browserStorage';

// This switch changes infrequently and successful admin writes publish the
// new value into this shared snapshot immediately. A fifteen-minute read TTL
// avoids refetching the same global setting on every route focus/visibility
// event while retaining periodic cross-tab reconciliation.
// RESILIENCE-ADMIN-SETTING-01: raised from 5 to 15 minutes and persisted to
// sessionStorage — an in-memory cache survived SPA navigations but not a
// remount of the console chunk, so the admin-only endpoint was re-fetched on
// every page navigation. sessionStorage keeps one fetch per tab session for
// the common case and stays scoped to this tab (no cross-account leakage).
const CACHE_TTL_MS = 15 * 60_000;
const STORAGE_KEY = 'marketplat:admin-developer-tools-setting:v1';

type CachedSetting = { value: DeveloperToolsSetting; fetchedAt: number };
type LoadedSetting = { value: DeveloperToolsSetting; stale: boolean };

let cached: CachedSetting | null = null;
let inFlight: Promise<LoadedSetting> | null = null;

/** The setting only exists for admins; never let anyone else reach the endpoint. */
function callerIsAdmin(): boolean {
  const state = useAuthStore.getState();
  return Boolean(
    state.isAuthenticated &&
    (state.user?.role === 'ADMIN' || state.user?.role === 'SUPER_ADMIN'),
  );
}

function readSessionCache(): CachedSetting | null {
  try {
    const raw = safeStorageGet(STORAGE_KEY, 'session');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedSetting;
    if (
      !parsed ||
      typeof parsed.fetchedAt !== 'number' ||
      !parsed.value ||
      typeof parsed.value.enabled !== 'boolean'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeSessionCache(entry: CachedSetting): void {
  try {
    safeStorageSet(STORAGE_KEY, JSON.stringify(entry), 'session');
  } catch {
    /* storage unavailable — the in-memory cache still applies */
  }
}

/**
 * Share the global developer-tools setting between the site-wide console and
 * the admin dashboard control. The previous two consumers fetched separately,
 * and focus + visibilitychange could trigger two more requests at once.
 *
 * A TTL and one in-flight promise coalesce those reads. When the server is
 * temporarily unavailable, keep the last known UI state instead of hiding
 * the console on a transient 5xx; the server remains authoritative for API
 * access and the next refresh will reconcile it.
 *
 * RESILIENCE-ADMIN-SETTING-01: the endpoint is admin-only, so non-admin
 * sessions resolve disabled without any network call.
 */
export function loadAdminDeveloperToolsSetting(): Promise<LoadedSetting> {
  if (!callerIsAdmin()) {
    return Promise.resolve({
      value: { enabled: false, updatedAt: null, backendDevelopmentMode: false },
      stale: false,
    });
  }
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return Promise.resolve({ value: cached.value, stale: false });
  }
  const sessionCached = readSessionCache();
  if (sessionCached && Date.now() - sessionCached.fetchedAt < CACHE_TTL_MS) {
    cached = sessionCached;
    return Promise.resolve({ value: sessionCached.value, stale: false });
  }
  if (inFlight) return inFlight;

  const request = adminApi.getDeveloperToolsSetting()
    .then((response) => {
      const value = response.data.data;
      if (!value || typeof value.enabled !== 'boolean') {
        throw new Error('Invalid developer-tools setting response');
      }
      cached = { value, fetchedAt: Date.now() };
      writeSessionCache(cached);
      return { value, stale: false } satisfies LoadedSetting;
    })
    .catch((error: unknown) => {
      if (cached) return { value: cached.value, stale: true } satisfies LoadedSetting;
      if (sessionCached) return { value: sessionCached.value, stale: true } satisfies LoadedSetting;
      throw error;
    })
    .finally(() => {
      if (inFlight === request) inFlight = null;
    });

  inFlight = request;
  return request;
}

/** Update the shared snapshot after a successful admin save and notify readers. */
export function publishAdminDeveloperToolsSetting(value: DeveloperToolsSetting): void {
  cached = { value, fetchedAt: Date.now() };
  writeSessionCache(cached);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('developer-tools-setting-changed', {
      detail: { enabled: value.enabled },
    }));
  }
}

/** Test-only reset is intentionally not exported from the public app surface. */
export function __resetAdminDeveloperToolsSettingForTests(): void {
  cached = null;
  inFlight = null;
  try {
    safeStorageRemove(STORAGE_KEY, 'session');
  } catch {
    /* ignore */
  }
}
