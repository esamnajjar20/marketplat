'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Notification } from '@/types/notification.types';

type Group = { label: string; items: Notification[] };
type Entry =
  | { kind: 'heading'; key: string; label: string; count: number }
  | { kind: 'notification'; key: string; notification: Notification };

type Props = {
  groups: Group[];
  renderNotification: (notification: Notification) => ReactNode;
  footer?: ReactNode;
};

const OVERSCAN_PX = 520;
const DEFAULT_NOTIFICATION_HEIGHT = 132;
const HEADING_HEIGHT = 44;
const VIRTUALIZE_AFTER = 40;

/** Variable-height windowing for the full notification centre. */
export function VirtualNotificationList({ groups, renderNotification, footer }: Props) {
  const entries = useMemo<Entry[]>(() => groups.flatMap((group) => [
    { kind: 'heading' as const, key: `heading:${group.label}`, label: group.label, count: group.items.length },
    ...group.items.map((notification) => ({
      kind: 'notification' as const,
      key: notification.id,
      notification,
    })),
  ]), [groups]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const heightsRef = useRef(new Map<string, number>());
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [supportsResizeObserver, setSupportsResizeObserver] = useState(false);
  // Start identically on server and client; enable windowing only after hydration.
  const canVirtualize = supportsResizeObserver && entries.length > VIRTUALIZE_AFTER;

  const offsets = useMemo(() => {
    const result = new Array<number>(entries.length + 1);
    result[0] = 0;
    entries.forEach((entry, index) => {
      const fallback = entry.kind === 'heading' ? HEADING_HEIGHT : DEFAULT_NOTIFICATION_HEIGHT;
      result[index + 1] = result[index]! + (heightsRef.current.get(entry.key) ?? fallback);
    });
    return result;
  }, [entries, measureVersion]);

  let startIndex = 0;
  let endIndex = entries.length;
  if (canVirtualize) {
    const lowerBound = (target: number) => {
      let low = 0;
      let high = entries.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (offsets[middle + 1]! < target) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    startIndex = Math.max(0, lowerBound(Math.max(0, scrollTop - OVERSCAN_PX)));
    endIndex = Math.min(entries.length, lowerBound(scrollTop + viewportHeight + OVERSCAN_PX) + 1);
  }

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    setSupportsResizeObserver(true);
    const updateViewport = () => setViewportHeight(element.clientHeight || 640);
    updateViewport();
    const observer = new ResizeObserver(updateViewport);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !canVirtualize) return;
    const observer = new ResizeObserver((records) => {
      let changed = false;
      for (const record of records) {
        const target = record.target as HTMLElement;
        const index = Number(target.dataset.virtualIndex);
        const entry = entries[index];
        if (!entry) continue;
        const height = record.borderBoxSize?.[0]?.blockSize ?? record.contentRect.height;
        if (height > 0 && Math.abs((heightsRef.current.get(entry.key) ?? 0) - height) > 1) {
          heightsRef.current.set(entry.key, height);
          changed = true;
        }
      }
      if (changed) setMeasureVersion((version) => version + 1);
    });
    element.querySelectorAll<HTMLElement>('[data-virtual-index]').forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [canVirtualize, entries, measureVersion, startIndex, endIndex]);

  useEffect(() => {
    heightsRef.current.clear();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
    setMeasureVersion((version) => version + 1);
  }, [entries[0]?.key]);

  const visibleEntries = canVirtualize ? entries.slice(startIndex, endIndex) : entries;
  const topSpacer = canVirtualize ? offsets[startIndex]! : 0;
  const bottomSpacer = canVirtualize ? offsets[entries.length]! - offsets[endIndex]! : 0;

  return (
    <div
      ref={scrollRef}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className={canVirtualize ? 'max-h-[72vh] overflow-y-auto overscroll-contain' : undefined}
      role="region"
      aria-label="قائمة الإشعارات"
    >
      {topSpacer > 0 && <div aria-hidden="true" style={{ height: topSpacer }} />}
      {visibleEntries.map((entry, visibleIndex) => {
        const absoluteIndex = startIndex + visibleIndex;
        return (
          <div
            key={entry.key}
            data-virtual-index={canVirtualize ? absoluteIndex : undefined}
            // The wrapper is a direct child of the scroll container, so making
            // the heading wrapper sticky actually pins it (a sticky element
            // nested in its own wrapper can never leave that wrapper).
            className={entry.kind === 'heading' ? 'sticky top-0 z-[1]' : undefined}
          >
            {entry.kind === 'heading' ? (
              <div
                role="heading"
                aria-level={3}
                className="flex items-center justify-between border-b border-border bg-surface-1 px-4 py-2.5"
              >
                <span className="text-sm-tight font-bold text-primary">{entry.label}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{entry.count}</span>
              </div>
            ) : renderNotification(entry.notification)}
          </div>
        );
      })}
      {bottomSpacer > 0 && <div aria-hidden="true" style={{ height: bottomSpacer }} />}
      {footer}
    </div>
  );
}
