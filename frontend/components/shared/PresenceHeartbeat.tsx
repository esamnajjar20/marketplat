'use client';

/**
 * Touches presence while the user is authenticated, the tab is visible,
 * and the device is online. Pauses on hidden tabs / offline (weak-net N1).
 */
import { useEffect } from 'react';
import { usersApi } from '@/api/users.api';
import { PRESENCE_HEARTBEAT_INTERVAL } from '@/lib/constants';
import { canBackgroundPoll } from '@/lib/polling';
import { getCsrfToken } from '@/lib/csrf';
import { subscribeNetworkLifecycle } from '@/lib/networkLifecycle';
import { useAuthStore, selectIsAuthenticated } from '@/store/auth.store';

// Delay before the first presence beat so the heartbeat stays out of the
// signed-in first paint; steady-state cadence stays PRESENCE_HEARTBEAT_INTERVAL.
export const FIRST_BEAT_DELAY_MS = 5_000;

export function PresenceHeartbeat() {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);

  useEffect(() => {
    if (!isAuthenticated) return;

    let intervalId: ReturnType<typeof setInterval> | null = null;
    // PERF: presence must not be in the first paint. The first beat is
    // deferred so the signed-in boot waterfall (auth refresh → bootstrap →
    // page data) is not competing with a PATCH the user cannot see; a few
    // seconds of delay is invisible against the 120s heartbeat cadence and
    // the server's last-seen tolerance.
    let firstBeatId: ReturnType<typeof setTimeout> | null = null;
    // Visibility/network lifecycle events can arrive close together. Keep a
    // single heartbeat in flight so a slow Redis/API response is never
    // multiplied by a resume event or an interval tick.
    let beatInFlight = false;

    const beat = () => {
      if (!canBackgroundPoll()) return;
      // FIX PRESENCE-CSRF-403: PATCH is state-changing, so the backend's
      // csrfProtection rejects it (403 "Invalid or missing CSRF token")
      // whenever the browser still holds the backend's csrfToken cookie
      // but the in-memory token is empty. That is exactly the state
      // after an offline → online transition (offline visual session:
      // isAuthenticated=true with no accessToken/csrfToken) or any
      // moment before AuthHydrationProvider's /auth/refresh finishes.
      // Skip this beat instead of sending a request doomed to 403; the
      // next interval tick (or 'online'/'visibilitychange') retries once
      // the refresh response has populated the token.
      if (!getCsrfToken() || beatInFlight) return;
      beatInFlight = true;
      void usersApi.touchPresence()
        .catch(() => {
          // Best-effort
        })
        .finally(() => {
          beatInFlight = false;
        });
    };

    const start = () => {
      if (intervalId != null) return;
      firstBeatId = setTimeout(() => {
        firstBeatId = null;
        beat();
      }, FIRST_BEAT_DELAY_MS);
      intervalId = setInterval(beat, PRESENCE_HEARTBEAT_INTERVAL);
    };

    const stop = () => {
      if (firstBeatId != null) {
        clearTimeout(firstBeatId);
        firstBeatId = null;
      }
      if (intervalId != null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const sync = () => {
      if (canBackgroundPoll()) start();
      else stop();
    };

    sync();
    document.addEventListener('visibilitychange', sync);
    const unsubscribeNetwork = subscribeNetworkLifecycle((event) => {
      if (event.type === 'online' || event.type === 'offline' || event.type === 'resume') sync();
    });

    return () => {
      stop();
      document.removeEventListener('visibilitychange', sync);
      unsubscribeNetwork();
    };
  }, [isAuthenticated]);

  return null;
}
