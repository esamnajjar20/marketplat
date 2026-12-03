import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { subscribeChatLiveStream } from '@/features/messaging/chat-live-stream';
import { discardChatMessagesForConversation } from '@/storage/chat-message-outbox';
import { discardChatMediaForConversation } from '@/storage/chat-media-outbox';
import { clearCachedChatMessagesForConversation } from '@/storage/chat-message-cache';
import type { ChatLiveEvent } from '@/features/messaging/chat-live-stream';

type Options = {
  userId?: string;
  getToken: () => string | null | undefined;
  refreshInbox: () => Promise<void>;
  refreshUnreadCounts: () => Promise<void>;
  /** Return true only when the inbox needs a REST reconciliation for this event. */
  onEvent?: (event: ChatLiveEvent) => boolean;
};

/** Keeps the native conversation list and unread badge in sync while the inbox is focused. */
export function useChatInboxLiveStream(options: Options): void {
  const { userId, getToken, refreshInbox, refreshUnreadCounts, onEvent } = options;
  const lastEventIdRef = useRef<string | null>(null);
  const currentUserIdRef = useRef<string | undefined>(undefined);
  const callbacksRef = useRef({ getToken, refreshInbox, refreshUnreadCounts, onEvent });
  callbacksRef.current = { getToken, refreshInbox, refreshUnreadCounts, onEvent };

  if (currentUserIdRef.current !== userId) {
    currentUserIdRef.current = userId;
    lastEventIdRef.current = null;
  }

  useFocusEffect(useCallback(() => {
    if (!userId || !callbacksRef.current.getToken()) return undefined;
    let focused = true;
    let streamStop: (() => void) | null = null;
    let fallbackPoll: ReturnType<typeof setInterval> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let countsRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    const refresh = () => {
      if (!focused || AppState.currentState !== 'active') return;
      void callbacksRef.current.refreshInbox();
      void callbacksRef.current.refreshUnreadCounts();
    };
    const scheduleRefresh = () => {
      if (!focused || refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
      }, 180);
    };
    const scheduleCountsRefresh = () => {
      if (!focused || countsRefreshTimer) return;
      countsRefreshTimer = setTimeout(() => {
        countsRefreshTimer = null;
        if (focused && AppState.currentState === 'active') {
          void callbacksRef.current.refreshUnreadCounts();
        }
      }, 180);
    };
    const stopFallback = () => {
      if (fallbackPoll) clearInterval(fallbackPoll);
      fallbackPoll = null;
    };
    const stopStream = () => {
      streamStop?.();
      streamStop = null;
    };
    const startFallback = () => {
      if (!focused || AppState.currentState !== 'active' || fallbackPoll) return;
      refresh();
      fallbackPoll = setInterval(refresh, 30_000);
    };
    const startStream = () => {
      stopStream();
      if (!focused || AppState.currentState !== 'active') return;
      streamStop = subscribeChatLiveStream({
        token: '',
        getToken: () => callbacksRef.current.getToken() ?? '',
        getLastEventId: () => lastEventIdRef.current,
        onEvent: (event, eventId) => {
          if (eventId) lastEventIdRef.current = eventId;
          if (event.type === 'connected') {
            stopFallback();
            return;
          }
          if (event.type === 'conversation:updated' && event.action === 'deleted' && userId && event.conversationId) {
            // A per-user delete must also cancel unsent offline work, otherwise
            // a later reconnect can retry against a conversation the user hid.
            void Promise.all([
              clearCachedChatMessagesForConversation(userId, event.conversationId),
              discardChatMessagesForConversation(userId, event.conversationId),
              discardChatMediaForConversation(userId, event.conversationId),
            ]).catch(() => undefined);
          }
          if (event.type === 'resync') {
            scheduleRefresh();
            return;
          }
          // Notifications can arrive while the user remains in the inbox.
          // Refresh only both unread badges, not the conversation list.
          if (event.type === 'notification') {
            scheduleCountsRefresh();
            return;
          }
          const needsRefresh = callbacksRef.current.onEvent
            ? callbacksRef.current.onEvent(event)
            : event.type === 'message:new' ||
              event.type === 'message:deleted' ||
              event.type === 'message:read' ||
              event.type === 'conversation:updated';
          if (needsRefresh) scheduleRefresh();
        },
        onUnsupported: startFallback,
        onRetry: startFallback,
      });
    };

    // The screen's own focus lifecycle performs the initial REST load. Avoid
    // issuing a duplicate inbox/count request merely because SSE is attached.
    startStream();
    const appStateSubscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        // Foreground recovery should always retry SSE. If the endpoint is
        // still unavailable or transport keeps failing, onUnsupported /
        // onRetry will re-enable the low-frequency REST fallback.
        stopFallback();
        startStream();
        refresh();
      } else {
        stopStream();
        stopFallback();
      }
    });

    return () => {
      focused = false;
      stopStream();
      stopFallback();
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = null;
      if (countsRefreshTimer) clearTimeout(countsRefreshTimer);
      countsRefreshTimer = null;
      appStateSubscription.remove();
    };
  }, [userId]));
}
