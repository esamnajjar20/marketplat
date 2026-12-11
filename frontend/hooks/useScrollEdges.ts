'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * VISUAL-BATCH2-02 / VISUAL-BATCH3-A4: tracks whether a horizontally
 * scrollable strip can scroll further toward its inline-start/end edges,
 * so callers can render gradient fades as the affordance. Math.abs on
 * scrollLeft keeps this correct across RTL scroll-origin models. Degrades
 * to the scroll listener alone where ResizeObserver is missing (jsdom,
 * very old browsers).
 */
export function useScrollEdges<T extends HTMLElement = HTMLDivElement>() {
  const listRef = useRef<T | null>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const max = list.scrollWidth - list.clientWidth;
      if (max <= 1) {
        setEdges((prev) => (prev.start || prev.end ? { start: false, end: false } : prev));
        return;
      }
      const x = Math.abs(list.scrollLeft);
      const next = { start: x > 1, end: x < max - 1 };
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver === 'undefined') {
      return () => list.removeEventListener('scroll', update);
    }
    // VISUAL-BATCH6-02/05: the first update() can run BEFORE the strip
    // reaches its final scrollWidth (webfont swap, async children), and a
    // ResizeObserver on the list alone never refires for that — the list's
    // own box doesn't change when its CONTENT overflows more. The fades
    // then stayed off on genuinely-overflowing strips (/favorites,
    // /settings). Watch the children too (their growth is what raises
    // scrollWidth) and re-check once fonts settle.
    const observer = new ResizeObserver(update);
    observer.observe(list);
    for (const child of Array.from(list.children)) observer.observe(child);
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.ready?.then(update).catch(() => undefined);
    return () => {
      list.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);

  return { listRef, edges } as const;
}

/** Gradient fade overlay classes for a scroll edge (RTL-aware). */
export const SCROLL_EDGE_FADE_CLASSES = {
  start: 'pointer-events-none absolute inset-y-0 start-0 z-10 w-8 bg-gradient-to-l from-background to-transparent',
  end: 'pointer-events-none absolute inset-y-0 end-0 z-10 w-8 bg-gradient-to-r from-background to-transparent',
} as const;
