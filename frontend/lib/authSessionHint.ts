/**
 * AUTH-ANON-REFRESH-01: decide whether the initial /auth/refresh call can be skipped.
 *
 * The refresh token lives in an httpOnly cookie that JS cannot read, so
 * AuthHydrationProvider used to call /auth/refresh on every page load. For a
 * visitor who never logged in that request always returns 401, which shows up as
 * a "Browser errors logged to console" failure in Lighthouse and costs one wasted
 * round-trip.
 *
 * IMPORTANT: the backend's `app_has_session` cookie is httpOnly (authCookies.ts,
 * setSessionHintCookie), so `document.cookie` can NEVER contain it. Only the
 * middleware can see it. The middleware therefore mirrors it into the
 * JS-readable `app_session_hint` cookie (see SESSION_HINT_MIRROR_COOKIE), and that
 * mirror is what the client checks. The mirror is written on the document response
 * itself, so it is already present in document.cookie when client JS first runs.
 * The backend sets its httpOnly `app_has_session` with the SAME maxAge as the
 * refresh-token cookie and clears both together, so "no hint anywhere" really
 * does mean "no session exists server-side".
 *
 * RESILIENCE-ANON-REFRESH-01: a persisted user in the auth store no longer
 * blocks the skip. The persisted user is localStorage state and says nothing
 * about whether the server-side session still exists — the hint cookies above
 * are the only truthful signal, and they exactly track the refresh cookie's
 * lifetime. This is what stopped the logged-out home page from firing a
 * doomed /auth/refresh?bootstrap=1 on every load for a visitor whose
 * localStorage still held a stale user after their cookies expired or were
 * cleared. AuthHydrationProvider clears that stale user when it skips.
 *
 * Skip the refresh only when there is:
 *   - no session hint (mirror or, if a deployment ever makes it readable, original),
 *   - and no `app_access_token` cookie.
 *
 * This is deliberately conservative: any cookie signal of a possible session,
 * and every non-browser / native-app context (no middleware mirror there),
 * still performs the refresh exactly as before.
 */
export const SESSION_HINT_MIRROR_COOKIE = 'app_session_hint';

export function hasCookie(cookieString: string, name: string): boolean {
  return cookieString
    .split(';')
    .some((part) => {
      const trimmed = part.trim();
      return trimmed.startsWith(`${name}=`) && trimmed.length > name.length + 1;
    });
}

export function shouldSkipAnonymousRefresh(opts: {
  cookieString: string;
  isNative: boolean;
}): boolean {
  if (opts.isNative) return false;
  if (hasCookie(opts.cookieString, SESSION_HINT_MIRROR_COOKIE)) return false;
  if (hasCookie(opts.cookieString, 'app_has_session')) return false;
  if (hasCookie(opts.cookieString, 'app_access_token')) return false;
  return true;
}
