import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { fetchUnreadCounts } from '@/features/messaging/messaging.api';
import { useAuthSession } from '@/features/auth/AuthContext';

export type UnreadCounts = { messages: number; notifications: number };

export function useUnreadCounts() {
    const { accessToken } = useAuthSession();
  const [counts, setCounts] = useState<UnreadCounts>({ messages: 0, notifications: 0 });
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const currentSequence = ++sequence.current;
    if (!accessToken) {
      setCounts({ messages: 0, notifications: 0 });
      return;
    }
    try {
      const next = await fetchUnreadCounts(accessToken);
      if (currentSequence === sequence.current) setCounts(prev => ({ ...prev, ...next }));
    } catch (error) {
      // Keep the last known counts when a temporary network failure occurs.
      if (__DEV__) console.warn('[useUnreadCounts] refresh failed:', error);
    }
  }, [accessToken]);

  // The inbox SSE handler knows when a thread crosses the unread boundary
  // (0 → 1 or 1 → 0), so it can keep the badge accurate without fetching both
  // message and notification counts after every incoming event.
  const adjustMessageCount = useCallback((delta: number) => {
    if (!Number.isFinite(delta) || delta === 0) return;
    sequence.current += 1;
    setCounts(previous => ({
      ...previous,
      messages: Math.max(0, previous.messages + Math.trunc(delta)),
    }));
  }, []);

  const adjustNotificationCount = useCallback((delta: number) => {
    if (!Number.isFinite(delta) || delta === 0) return;
    sequence.current += 1;
    setCounts(previous => ({
      ...previous,
      notifications: Math.max(0, previous.notifications + Math.trunc(delta)),
    }));
  }, []);

  useFocusEffect(useCallback(() => {
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      sequence.current += 1;
      subscription.remove();
    };
  }, [refresh]));

  return { counts, refresh, adjustMessageCount, adjustNotificationCount };
}
