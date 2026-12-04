/**
 * __tests__/unit/lib/capacitor-deepLinks.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registerDeepLinkListener } from '@/lib/capacitor/deepLinks';
import { isNativePlatform } from '@/lib/capacitor/platform';

vi.mock('@/lib/capacitor/platform', () => ({
  isNativePlatform: vi.fn(async () => false),
}));

const remove = vi.fn();
const addListener = vi.fn(async (_event: string, cb: (e: { url: string }) => void) => {
  (addListener as unknown as { _cb?: (e: { url: string }) => void })._cb = cb;
  return { remove };
});

vi.mock('@capacitor/app', () => ({
  App: { addListener },
}));

describe('registerDeepLinkListener', () => {
  beforeEach(() => {
    vi.mocked(isNativePlatform).mockResolvedValue(false);
    addListener.mockClear();
    remove.mockClear();
  });

  it('is no-op on web and returns cleanup', async () => {
    const push = vi.fn();
    const cleanup = await registerDeepLinkListener({ push });
    expect(addListener).not.toHaveBeenCalled();
    expect(() => cleanup()).not.toThrow();
  });

  it('registers listener on native and routes marketplat:// URLs', async () => {
    vi.mocked(isNativePlatform).mockResolvedValue(true);
    const push = vi.fn();
    const cleanup = await registerDeepLinkListener({ push });
    expect(addListener).toHaveBeenCalledWith('appUrlOpen', expect.any(Function));

    const cb = (addListener as unknown as { _cb: (e: { url: string }) => void })._cb;
    cb({ url: 'marketplat://ads/123' });
    expect(push).toHaveBeenCalledWith('/ads/123');

    // HTTPS deep links are only accepted from the configured app origin;
    // foreign origins are ignored. (The test-env fallback APP_URL is
    // http://localhost:3000, and extractInAppPath only accepts https: —
    // the accept path is covered below with a stubbed NEXT_PUBLIC_APP_URL.)
    cb({ url: 'https://example.com/stores/s1?x=1' });
    // foreign origin → no push
    expect(push).toHaveBeenCalledTimes(1);

    cb({ url: 'not-a-url' });
    // invalid → no push
    expect(push).toHaveBeenCalledTimes(1);

    cleanup();
    expect(remove).toHaveBeenCalled();
  });

  it('routes https deep links from the configured app origin', async () => {
    // APP_URL is computed at module load; reload the module graph with a
    // stubbed NEXT_PUBLIC_APP_URL so the https accept path is reachable.
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example');
    vi.resetModules();
    const { registerDeepLinkListener: registerFresh } = await import('@/lib/capacitor/deepLinks');
    const { isNativePlatform: isNativeFresh } = await import('@/lib/capacitor/platform');
    vi.mocked(isNativeFresh).mockResolvedValue(true);

    const push = vi.fn();
    await registerFresh({ push });
    const cb = (addListener as unknown as { _cb: (e: { url: string }) => void })._cb;

    cb({ url: 'https://app.example/stores/s1?x=1' });
    expect(push).toHaveBeenCalledWith('/stores/s1?x=1');

    cb({ url: 'https://other.example/stores/s1?x=1' });
    expect(push).toHaveBeenCalledTimes(1);

    vi.unstubAllEnvs();
    vi.resetModules();
  });
});
