/**
 * __tests__/app/WarmingDebugPage.test.tsx
 *
 * Covers the WARMING-DEBUG-VIS-01 change: the page polls
 * buildWarmingReport() every 10s, but must skip the poll while the
 * tab is hidden (hidden-tab polling wastes battery/radio on a
 * diagnostic surface) and refresh once when the tab becomes visible
 * again. Also covers the manual "تحديث" refresh button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import WarmingDebugPage from '@/app/(admin)/admin/debug/warming/page';
import { buildWarmingReport } from '@/lib/offlineWarmingDebug';

vi.mock('@/lib/offlineWarmingDebug', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/offlineWarmingDebug')>();
  return { ...original, buildWarmingReport: vi.fn() };
});

vi.mock('@/lib/offlineRouteShells', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/offlineRouteShells')>();
  return {
    ...original,
    warmRouteShellsAtomic: vi.fn(() => Promise.resolve()),
    warmPersonalShellsAtomic: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('@/lib/offlineCoreBundle', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/offlineCoreBundle')>();
  return { ...original, warmCoreBundle: vi.fn(() => Promise.resolve()) };
});

vi.mock('@/lib/offlineWarmingState', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/offlineWarmingState')>();
  return { ...original, clearSnapshot: vi.fn(() => Promise.resolve()) };
});

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

const REPORT = {
  generatedAt: Date.now(),
  online: true,
  plan: {
    tier: 'core',
    online: true,
    concurrency: 2,
    interBatchDelayMs: 0,
    interRouteDelayMs: 0,
    requestTimeoutMs: 5000,
    minRoutes: 3,
    reason: 'test',
  },
  coordination: 'web-locks',
  throttle: { routeShells: 0, personalShells: 0, coreBundle: 0 },
  snapshot: null,
  publicRoutes: [],
  personalRoutes: [],
  liveUrlsCount: 0,
  caches: [],
  storage: null,
} as const;

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

/** Flush pending microtasks so resolved promises reach setState. */
async function flush() {
  await act(async () => {});
}

describe('WarmingDebugPage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(buildWarmingReport).mockResolvedValue(REPORT as never);
    setVisibility('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads the report once on mount', async () => {
    render(<WarmingDebugPage />);
    await flush();
    expect(screen.getByText('تشخيص التسخين')).toBeInTheDocument();
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
  });

  it('polls every 10s while the tab is visible', async () => {
    render(<WarmingDebugPage />);
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(buildWarmingReport).toHaveBeenCalledTimes(2);
  });

  it('skips the 10s poll while the tab is hidden', async () => {
    render(<WarmingDebugPage />);
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
  });

  it('refreshes once when the tab becomes visible again', async () => {
    render(<WarmingDebugPage />);
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(2);
  });

  it('manual refresh button re-fetches the report', async () => {
    render(<WarmingDebugPage />);
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'تحديث' }));
    await flush();
    expect(buildWarmingReport).toHaveBeenCalledTimes(2);
  });
});
