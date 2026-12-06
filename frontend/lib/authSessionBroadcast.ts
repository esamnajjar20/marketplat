/**
 * Cross-tab session boundary signal.
 *
 * Access/refresh tokens are deliberately never sent through this channel.
 * The message only tells sibling tabs that the local session ended and their
 * user-scoped state must be cleared as well.
 */
import { safeStorageRemove, safeStorageSet } from '@/lib/browserStorage';


const CHANNEL_NAME = 'marketplat-auth-session';
const STORAGE_KEY = 'marketplat:auth-session-event';
const EVENT_TYPE = 'SESSION_ENDED';

/**
 * Nonces of SESSION_ENDED events this tab published itself.
 *
 * FIX LOGOUT-SELF-REDIRECT-01: BroadcastChannel delivers a posted message to
 * every OTHER BroadcastChannel object on the same name — including ones in
 * the posting tab. AuthHydrationProvider subscribes with its own channel, so
 * a deliberate logout (which publishes here and then navigates home) was ALSO
 * picked up by the initiating tab's subscriber, which then replaced the home
 * navigation with /login?reason=session_expired. Logging out on purpose
 * landed the user on a "session expired" screen. The storage-event path only
 * fires in other tabs, so only the BroadcastChannel path needs the filter.
 */
const ownNonces = new Set<string>();

type SessionEndedEvent = {
  type: typeof EVENT_TYPE;
  userId: string | null;
  nonce: string;
};

function makeNonce(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function publishSessionEnded(userId: string | null): void {
  if (typeof window === 'undefined') return;
  const event: SessionEndedEvent = {
    type: EVENT_TYPE,
    userId,
    nonce: makeNonce(),
  };
  ownNonces.add(event.nonce);

  try {
    const channel = typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(CHANNEL_NAME)
      : null;
    if (channel) {
      channel.postMessage(event);
      channel.close();
    }
  } catch {
    // localStorage fallback below
  }

  try {
    safeStorageSet(STORAGE_KEY, JSON.stringify(event));
    safeStorageRemove(STORAGE_KEY);
  } catch {
    // Private mode / storage disabled — the current tab still cleans itself.
  }
}

export function subscribeToSessionEnded(
  onSessionEnded: (event: SessionEndedEvent) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;

  let channel: BroadcastChannel | null = null;
  const onMessage = (event: MessageEvent<SessionEndedEvent>) => {
    if (event.data?.type !== EVENT_TYPE) return;
    // Ignore events this tab published itself (see ownNonces above): the
    // initiating tab already handles its own logout navigation.
    if (ownNonces.has(event.data.nonce)) {
      ownNonces.delete(event.data.nonce);
      return;
    }
    onSessionEnded(event.data);
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.addEventListener('message', onMessage);
    }
  } catch {
    channel = null;
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as SessionEndedEvent;
      if (parsed?.type === EVENT_TYPE) onSessionEnded(parsed);
    } catch {
      // Ignore malformed cross-tab signals.
    }
  };

  window.addEventListener('storage', onStorage);

  return () => {
    channel?.removeEventListener('message', onMessage);
    channel?.close();
    window.removeEventListener('storage', onStorage);
  };
}
