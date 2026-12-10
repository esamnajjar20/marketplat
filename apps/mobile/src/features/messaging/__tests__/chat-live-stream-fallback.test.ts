import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hook only uses useCallback from React; an identity mock lets the test
// drive the hook as a plain function without a renderer.
vi.mock('react', () => ({
  useCallback: <T extends (...args: never[]) => unknown>(fn: T): T => fn,
}));

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

let focusCallback: (() => (() => void) | void) | null = null;
vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | void) => {
    focusCallback = callback;
  },
}));

type CapturedOptions = {
  token: string;
  getToken: () => string;
  getLastEventId: () => string | null;
  onEvent: (event: { type: string }, eventId: string | null) => void;
  onUnsupported: () => void;
  onRetry?: () => void;
};
let capturedStreamOptions: CapturedOptions | null = null;
const stopStream = vi.fn();
vi.mock('@/features/messaging/chat-live-stream', () => ({
  subscribeChatLiveStream: vi.fn((options: CapturedOptions) => {
    capturedStreamOptions = options;
    return stopStream;
  }),
}));

import { useChatLiveStream } from '@/features/messaging/useChatLiveStream';
import { AppState } from 'react-native';

function mountHook() {
  const load = vi.fn(async () => undefined);
  const refreshLatestMessages = vi.fn(async () => undefined);
  useChatLiveStream({
    id: 'conv-1',
    userId: 'user-1',
    getToken: () => 'token-1',
    getLastEventId: () => null,
    setLastEventId: () => undefined,
    load,
    refreshLatestMessages,
    onEvent: () => undefined,
  });
  const cleanup = focusCallback?.();
  return { load, refreshLatestMessages, cleanup };
}

describe('useChatLiveStream REST fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    focusCallback = null;
    capturedStreamOptions = null;
    stopStream.mockClear();
    (AppState as { currentState: string }).currentState = 'active';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes an onRetry handler so repeated SSE transport failures enable the REST fallback', () => {
    mountHook();
    expect(capturedStreamOptions).not.toBeNull();
    // The inbox and notification streams both wire onRetry -> fallback polling;
    // the conversation screen must do the same or an open chat goes silently stale.
    expect(typeof capturedStreamOptions?.onRetry).toBe('function');
  });

  it('polls refreshLatestMessages immediately and every 30s once onRetry fires', async () => {
    const { refreshLatestMessages } = mountHook();
    expect(refreshLatestMessages).not.toHaveBeenCalled();
    capturedStreamOptions?.onRetry?.();
    expect(refreshLatestMessages).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refreshLatestMessages).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refreshLatestMessages).toHaveBeenCalledTimes(3);
  });

  it('stops the fallback poll again once the stream reports connected', async () => {
    const { refreshLatestMessages } = mountHook();
    capturedStreamOptions?.onRetry?.();
    expect(refreshLatestMessages).toHaveBeenCalledTimes(1);
    capturedStreamOptions?.onEvent({ type: 'connected' }, null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshLatestMessages).toHaveBeenCalledTimes(1);
  });

  it('does not poll while the app is backgrounded', async () => {
    const { refreshLatestMessages } = mountHook();
    capturedStreamOptions?.onRetry?.();
    expect(refreshLatestMessages).toHaveBeenCalledTimes(1);
    (AppState as { currentState: string }).currentState = 'background';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshLatestMessages).toHaveBeenCalledTimes(1);
  });
});
