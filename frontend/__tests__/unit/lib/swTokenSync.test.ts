/**
 * __tests__/unit/lib/swTokenSync.test.ts
 * T700: SW posts SW_TOKEN_REFRESHED after its own /auth/refresh so the
 * page stops sending a stale X-CSRF-Token; SW_REQUEST_REFRESH asks the
 * visible page to refresh on the SW's behalf and reply on its port.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const setCsrfToken = vi.fn();
const refreshSessionShared = vi.fn();
const isSessionRevoked = vi.fn();
const controller = {};
const port = { postMessage: vi.fn(), close: vi.fn() };

vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ setCsrfToken, accessToken: 'fresh-access' }) },
}));
vi.mock('@/api/client', () => ({
  refreshSessionShared: (...args: unknown[]) => refreshSessionShared(...args),
  isSessionRevoked: () => isSessionRevoked(),
}));

type Listener = (event: { data: unknown; source?: object; ports?: typeof port[] }) => void;
let listeners: Listener[];
let originalSW: PropertyDescriptor | undefined;

const installSW = () => {
  listeners = [];
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller,
      addEventListener: (_type: string, cb: Listener) => { listeners.push(cb); },
    },
  });
};
const emit = (data: unknown, source?: object, ports?: typeof port[]) => {
  for (const l of listeners) l({ data, source, ports });
};
const refreshRequest = { type: 'SW_REQUEST_REFRESH' };
const failure = { type: 'SW_QUEUE_REFRESH_RESULT', ok: false };

beforeEach(() => {
  vi.resetModules();
  setCsrfToken.mockReset();
  refreshSessionShared.mockReset().mockResolvedValue({ data: { data: {
    tokens: { accessToken: 'fresh-access' }, csrfToken: 'fresh-csrf',
  } } });
  isSessionRevoked.mockReset().mockReturnValue(false);
  port.postMessage.mockClear();
  port.close.mockClear();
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

  it('returns refreshed credentials only on the requesting controller’s port', async () => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit(refreshRequest, controller, [port]);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'SW_QUEUE_REFRESH_RESULT', ok: true, accessToken: 'fresh-access', csrfToken: 'fresh-csrf',
    }));
    expect(refreshSessionShared).toHaveBeenCalledTimes(1);
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('rejects requests without a private port or from a different worker', async () => {
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit(refreshRequest, controller, []);
    emit(refreshRequest, {}, [port]);
    expect(refreshSessionShared).not.toHaveBeenCalled();
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it('returns no credentials on refresh failure', async () => {
    refreshSessionShared.mockRejectedValueOnce(new Error('refresh failed'));
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit(refreshRequest, controller, [port]);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(failure));
  });

  it('does not give the worker credentials if logout happens during refresh', async () => {
    isSessionRevoked.mockReturnValueOnce(false).mockReturnValue(true);
    const { initSwTokenSync } = await import('@/lib/swTokenSync');
    initSwTokenSync();
    emit(refreshRequest, controller, [port]);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(failure));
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
