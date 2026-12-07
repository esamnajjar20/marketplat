/**
 * __tests__/unit/hooks/useLongPress.test.ts
 * Touch/pen long-press: delay, move tolerance, mouse exclusion and the
 * consumeFired click-swallow contract.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLongPress } from '@/hooks/useLongPress';

const pointerEvent = (type: string, x = 0, y = 0) =>
  ({ pointerType: type, clientX: x, clientY: y }) as never;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const setup = (onLongPress = vi.fn(), options = {}) => {
  const utils = renderHook(() => useLongPress({ onLongPress, ...options }));
  return { onLongPress, ...utils };
};

describe('useLongPress', () => {
  it('fires once after the delay on a touch press', () => {
    const { result, onLongPress } = setup();
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch', 10, 10)); });
    act(() => { vi.advanceTimersByTime(419); });
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2); });
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('honours a custom delay', () => {
    const { result, onLongPress } = setup(vi.fn(), { delay: 800 });
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch')); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(300); });
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('ignores mouse pointers entirely', () => {
    const { result, onLongPress } = setup();
    act(() => { result.current.handlers.onPointerDown(pointerEvent('mouse')); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('cancels when the finger travels beyond the move tolerance', () => {
    const { result, onLongPress } = setup(vi.fn(), { moveTolerance: 10 });
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch', 0, 0)); });
    act(() => { result.current.handlers.onPointerMove(pointerEvent('touch', 30, 0)); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('tolerates small finger jitter inside the move tolerance', () => {
    const { result, onLongPress } = setup(vi.fn(), { moveTolerance: 10 });
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch', 0, 0)); });
    act(() => { result.current.handlers.onPointerMove(pointerEvent('touch', 3, 4)); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it.each(['onPointerUp', 'onPointerCancel', 'onPointerLeave'] as const)('cancels on %s before the delay', (handler) => {
    const { result, onLongPress } = setup();
    act(() => { result.current.handlers.onPointerDown(pointerEvent('pen')); });
    act(() => { (result.current.handlers[handler] as (e: unknown) => void)(pointerEvent('pen')); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('consumeFired reports a fired press exactly once', () => {
    const { result } = setup();
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch')); });
    expect(result.current.consumeFired()).toBe(false);
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current.consumeFired()).toBe(true);
    expect(result.current.consumeFired()).toBe(false);
  });

  it('always calls the latest callback', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ cb }) => useLongPress({ onLongPress: cb }),
      { initialProps: { cb: first } },
    );
    rerender({ cb: second });
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch')); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('clears a pending press on unmount', () => {
    const { result, onLongPress, unmount } = setup();
    act(() => { result.current.handlers.onPointerDown(pointerEvent('touch')); });
    unmount();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onLongPress).not.toHaveBeenCalled();
  });
});
