/**
 * __tests__/unit/hooks/usePendingDraftsCount.test.ts
 * DRAFTS-BADGE-01: the BottomNav drafts badge — lazy-loads the drafts
 * module only for a signed-in user and refreshes on drafts updates,
 * reconnect, SW queue replay and tab visibility.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const { countPendingAdDrafts, reportBackgroundFailure } = vi.hoisted(() => ({
  countPendingAdDrafts: vi.fn(async (_uid: string) => 3),
  reportBackgroundFailure: vi.fn(),
}));
let networkListener: ((event: { type: string }) => void) | null = null;
let swListeners: ((event: { data: unknown }) => void)[];

vi.mock('@/lib/offlineAdDrafts', () => ({ countPendingAdDrafts }));
vi.mock('@/lib/backgroundTask', () => ({ reportBackgroundFailure }));
vi.mock('@/lib/networkLifecycle', () => ({
  subscribeNetworkLifecycle: (cb: (event: { type: string }) => void) => {
    networkListener = cb;
    return vi.fn();
  },
}));

import { usePendingDraftsCount } from '@/hooks/usePendingDraftsCount';

const emitSw = (data: unknown) => { for (const l of swListeners) l({ data }); };

beforeEach(() => {
  countPendingAdDrafts.mockClear().mockResolvedValue(3);
  reportBackgroundFailure.mockClear();
  networkListener = null;
  swListeners = [];
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (_t: string, cb: (event: { data: unknown }) => void) => { swListeners.push(cb); },
      removeEventListener: (_t: string, cb: (event: { data: unknown }) => void) => {
        swListeners = swListeners.filter((l) => l !== cb);
      },
    },
  });
});
afterEach(() => {
  delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('usePendingDraftsCount', () => {
  it('stays at zero and never loads the drafts module without a user', async () => {
    const { result } = renderHook(() => usePendingDraftsCount(null));
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current).toBe(0);
    expect(countPendingAdDrafts).not.toHaveBeenCalled();
  });

  it('resets to zero when the user signs out', async () => {
    const { result, rerender } = renderHook(
      ({ uid }: { uid: string | null }) => usePendingDraftsCount(uid),
      { initialProps: { uid: 'u1' } },
    );
    await waitFor(() => expect(result.current).toBe(3));
    rerender({ uid: null as unknown as string });
    expect(result.current).toBe(0);
  });

  it('loads the pending count for the signed-in user', async () => {
    const { result } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(result.current).toBe(3));
    expect(countPendingAdDrafts).toHaveBeenCalledWith('u1');
  });

  it('refreshes on the offline-drafts:updated event', async () => {
    const { result } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(result.current).toBe(3));
    countPendingAdDrafts.mockResolvedValue(5);
    act(() => { window.dispatchEvent(new Event('offline-drafts:updated')); });
    await waitFor(() => expect(result.current).toBe(5));
  });

  it('refreshes when the network comes back online', async () => {
    const { result } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(result.current).toBe(3));
    countPendingAdDrafts.mockResolvedValue(1);
    act(() => { networkListener?.({ type: 'online' }); });
    await waitFor(() => expect(result.current).toBe(1));
  });

  it('refreshes on a QUEUE_REPLAYED service-worker message only', async () => {
    const { result } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(result.current).toBe(3));
    countPendingAdDrafts.mockClear().mockResolvedValue(7);
    act(() => { emitSw({ type: 'SOMETHING_ELSE' }); });
    await new Promise((r) => setTimeout(r, 10));
    expect(countPendingAdDrafts).not.toHaveBeenCalled();
    act(() => { emitSw({ type: 'QUEUE_REPLAYED' }); });
    await waitFor(() => expect(result.current).toBe(7));
  });

  it('reports background failures instead of crashing', async () => {
    countPendingAdDrafts.mockRejectedValue(new Error('idb down'));
    const { result } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(reportBackgroundFailure).toHaveBeenCalled());
    expect(result.current).toBe(0);
  });

  it('ignores a stale read after unmount', async () => {
    let resolveLate!: (n: number) => void;
    countPendingAdDrafts.mockImplementation(() => new Promise((r) => { resolveLate = r; }));
    const { result, unmount } = renderHook(() => usePendingDraftsCount('u1'));
    await waitFor(() => expect(countPendingAdDrafts).toHaveBeenCalled());
    unmount();
    await act(async () => { resolveLate(9); });
    expect(result.current).toBe(0);
  });
});
