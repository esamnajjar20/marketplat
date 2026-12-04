'use client';

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

interface Options {
  /** Fired once when a touch/pen press is held for `delay` ms. */
  onLongPress: () => void;
  delay?: number;
  /** Finger travel (px) that cancels the press — i.e. the user is scrolling. */
  moveTolerance?: number;
}

/**
 * Long-press for touch and pen. Mouse is ignored on purpose (desktop uses
 * click / right-click). `consumeFired()` lets a click handler swallow the
 * click that browsers emit right after the finger lifts.
 */
export function useLongPress({ onLongPress, delay = 420, moveTolerance = 10 }: Options) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;

  const clear = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    startRef.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const onPointerDown = useCallback((event: ReactPointerEvent) => {
    if (event.pointerType === 'mouse') return;
    clear();
    firedRef.current = false;
    startRef.current = { x: event.clientX, y: event.clientY };
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      firedRef.current = true;
      try { navigator.vibrate?.(12); } catch { /* vibration is optional */ }
      callbackRef.current();
    }, delay);
  }, [clear, delay]);

  const onPointerMove = useCallback((event: ReactPointerEvent) => {
    const start = startRef.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > moveTolerance) clear();
  }, [clear, moveTolerance]);

  const consumeFired = useCallback(() => {
    const fired = firedRef.current;
    firedRef.current = false;
    return fired;
  }, []);

  return {
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
    },
    consumeFired,
  };
}
