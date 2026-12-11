/**
 * Unit tests for useAuthRestoreRetry: spaced background session retries.
 * Place under: frontend/__tests__/hooks/useAuthRestoreRetry.test.tsx
 * Run: npx vitest run __tests__/hooks/useAuthRestoreRetry.test.tsx
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  refreshSessionShared: vi.fn(),
  logout: vi.fn(),
  isAuthenticated: false,
}));

vi.mock('@/api/client', () => ({ refreshSessionShared: mocks.refreshSessionShared }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ isAuthenticated: mocks.isAuthenticated, logout: mocks.logout }) },
}));

import { useAuthRestoreRetry } from '@/hooks/useAuthRestoreRetry';

beforeEach(() => {
  vi.useFakeTimers();
  mocks.refreshSessionShared.mockReset().mockResolvedValue(undefined);
  mocks.logout.mockReset();
  mocks.isAuthenticated = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useAuthRestoreRetry', () => {
  it('does nothing while inactive', () => {
    renderHook(() => useAuthRestoreRetry(false));
    vi.advanceTimersByTime(60_000);
    expect(mocks.refreshSessionShared).not.toHaveBeenCalled();
  });

  it('schedules spaced retries while the session stays unverified', async () => {
    renderHook(() => useAuthRestoreRetry(true));
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(8_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(3);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(4);
  });

  it('keeps retrying after the initial backoff so a later warmup can recover', async () => {
    mocks.refreshSessionShared.mockRejectedValue({ statusCode: 503 });
    renderHook(() => useAuthRestoreRetry(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(56_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(4);
    mocks.refreshSessionShared.mockImplementation(async () => { mocks.isAuthenticated = true; });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(5);
    expect(mocks.isAuthenticated).toBe(true);
  });

  it('stops auto-retrying once authenticated', async () => {
    renderHook(() => useAuthRestoreRetry(true));
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(1);
    mocks.isAuthenticated = true;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(1);
  });

  it('manual retry() calls the refresh and toggles retrying', async () => {
    const { result } = renderHook(() => useAuthRestoreRetry(false));
    await act(async () => { await result.current.retry(); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(1);
    expect(result.current.retrying).toBe(false);
  });

  it('logs out on a definite session rejection', async () => {
    mocks.refreshSessionShared.mockRejectedValue({ statusCode: 401 });
    const { result } = renderHook(() => useAuthRestoreRetry(false));
    await act(async () => { await result.current.retry(); });
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });

  it('keeps the session on transient failures (no logout)', async () => {
    mocks.refreshSessionShared.mockRejectedValue({ statusCode: 500 });
    const { result } = renderHook(() => useAuthRestoreRetry(false));
    await act(async () => { await result.current.retry(); });
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  it('does not stack overlapping manual retries', async () => {
    let release!: () => void;
    mocks.refreshSessionShared.mockImplementation(() => new Promise<void>((r) => { release = r; }));
    const { result } = renderHook(() => useAuthRestoreRetry(false));
    let p1!: Promise<void>;
    await act(async () => { p1 = result.current.retry(); });
    await act(async () => { await result.current.retry(); });
    expect(mocks.refreshSessionShared).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await p1; });
  });

  it('cancels pending timers on unmount', async () => {
    const { unmount } = renderHook(() => useAuthRestoreRetry(true));
    unmount();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(mocks.refreshSessionShared).not.toHaveBeenCalled();
  });
});
