/**
 * __tests__/unit/lib/swTokenSync.test.ts
 * T700: SW posts SW_TOKEN_REFRESHED after its own /auth/refresh so the
 * page stops sending a stale X-CSRF-Token; SW_REQUEST_REFRESH asks the
 * visible page to refresh on the SW's behalf and then replay the queue.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const setCsrfToken = vi.fn();
const refreshSessionShared = vi.fn();
const requestQueueReplay = vi.fn();

vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ setCsrfToken }) },
}));
vi.mock('@/api/client', () => ({
  refreshSessionShared: (...args: unknown[]) => refreshSessionShared(...args),
}));
vi.mock('@/lib/offlineQueue', () => ({
  requestQueueReplay: (...args: unknown[]) => requestQueueReplay(...args),
}));

type Listener = (event: { data: unknown }) => void;
let listeners: Listener[];
let originalSW: PropertyDescriptor | undefined;

const installSW = () => {
  listeners = [];
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (_type: string, cb: Listener) => { listeners.push(cb); },
    },
  });
};
const emit = (data: unknown) => { for (const l of listeners) l({ data }); };

beforeEach(() => {
  vi.resetModules();
  setCsrfToken.mockReset();
  refreshSessionShared.mockReset().mockResolvedValue(undefined);
  requestQueueReplay.mockReset().mockResolvedValue(undefined);
  originalSW = Object.getOwnPropertyDescriptor(globalThis.navigator, 'serviceWorker');
  installSW();
});
afterEach(() => {
  if (originalSW) {
    Object.defineProperty(globalThis.navigator, 'serviceWorker', originalSW);
  } else {
    delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
  }
  vi.restoreAllMocks();
});

describe('initSwTokenSync', () => {
  it('is a no-op when the browser has no serviceWorker', async () => {
    delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    expect(() => initSwTokenSync()).not.toThrow();
    expect(listeners).toHaveLength(0);
  });

  it('registers exactly one listener even when called twice', async () => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    initSwTokenSync();
    expect(listeners).toHaveLength(1);
  });

  it('writes a valid SW_TOKEN_REFRESHED token into the auth store', async () => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit({ type: 'SW_TOKEN_REFRESHED', csrfToken: 'new-token-123' });
    expect(setCsrfToken).toHaveBeenCalledWith('new-token-123');
  });

  it.each([
    ['a different message type', { type: 'OTHER', csrfToken: 'x' }],
    ['an empty csrfToken', { type: 'SW_TOKEN_REFRESHED', csrfToken: '' }],
    ['a non-string csrfToken', { type: 'SW_TOKEN_REFRESHED', csrfToken: 42 }],
    ['a missing csrfToken', { type: 'SW_TOKEN_REFRESHED' }],
    ['null', null],
    ['a primitive', 'SW_TOKEN_REFRESHED'],
  ])('ignores %s', async (_label, data) => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit(data);
    expect(setCsrfToken).not.toHaveBeenCalled();
  });

  it('answers SW_REQUEST_REFRESH with a page-side refresh, then replays the queue', async () => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit({ type: 'SW_REQUEST_REFRESH' });
    await vi.waitFor(() => expect(requestQueueReplay).toHaveBeenCalledTimes(1));
    expect(refreshSessionShared).toHaveBeenCalledTimes(1);
  });

  it('swallows a failing refresh without replaying the queue', async () => {
    refreshSessionShared.mockRejectedValueOnce(new Error('refresh failed'));
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit({ type: 'SW_REQUEST_REFRESH' });
    await new Promise((r) => setTimeout(r, 10));
    expect(requestQueueReplay).not.toHaveBeenCalled();
  });

  it('warns instead of crashing when setCsrfToken throws', async () => {
    setCsrfToken.mockImplementationOnce(() => { throw new Error('boom'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    expect(() => emit({ type: 'SW_TOKEN_REFRESHED', csrfToken: 'tok' })).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });
});
