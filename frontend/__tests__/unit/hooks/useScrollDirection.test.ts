/**
 * __tests__/unit/hooks/useScrollDirection.test.ts
 * Scroll-direction signal for mobile chrome: jitter tolerance, top-of-page
 * stickiness and the optional hideAfter threshold.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useScrollDirection } from '@/hooks/useScrollDirection';

const setScrollY = (y: number) => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
};
const scrollTo = async (y: number) => {
  setScrollY(y);
  window.dispatchEvent(new Event('scroll'));
  // The hook coalesces through requestAnimationFrame.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

beforeEach(() => {
  setScrollY(0);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
});
afterEach(() => vi.unstubAllGlobals());

describe('useScrollDirection', () => {
  it('starts up, near the top and visible', () => {
    const { result } = renderHook(() => useScrollDirection());
    expect(result.current).toEqual({ direction: 'up', isNearTop: true, hidden: false });
  });

  it('hides only after a deliberate downward scroll past the threshold', async () => {
    const { result } = renderHook(() => useScrollDirection({ threshold: 10 }));
    await scrollTo(5); // below threshold — jitter
    expect(result.current.direction).toBe('up');
    await scrollTo(100);
    expect(result.current.direction).toBe('down');
    expect(result.current.hidden).toBe(true);
  });

  it('stays visible near the top even while scrolling down', async () => {
    const { result } = renderHook(() => useScrollDirection({ topOffset: 48 }));
    await scrollTo(30); // past threshold but above topOffset
    expect(result.current.direction).toBe('up');
    expect(result.current.isNearTop).toBe(true);
    expect(result.current.hidden).toBe(false);
  });

  it('returns to up on a deliberate upward scroll', async () => {
    const { result } = renderHook(() => useScrollDirection({ threshold: 10 }));
    await scrollTo(200);
    expect(result.current.hidden).toBe(true);
    await scrollTo(150);
    expect(result.current.direction).toBe('up');
    expect(result.current.hidden).toBe(false);
  });

  it('respects hideAfter: a small downward nudge below it does not hide', async () => {
    const { result } = renderHook(() => useScrollDirection({ threshold: 10, hideAfter: 300 }));
    await scrollTo(120);
    expect(result.current.direction).toBe('up');
    await scrollTo(400);
    expect(result.current.direction).toBe('down');
  });

  it('clamps negative scroll values (iOS bounce) to zero', async () => {
    const { result } = renderHook(() => useScrollDirection());
    await scrollTo(-40);
    expect(result.current.isNearTop).toBe(true);
    expect(result.current.hidden).toBe(false);
  });

  it('removes the scroll listener on unmount', async () => {
    const { result, unmount } = renderHook(() => useScrollDirection());
    await scrollTo(200);
    unmount();
    const direction = result.current.direction;
    await scrollTo(0);
    expect(result.current.direction).toBe(direction);
  });
});
