'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type TabsBarVariant = 'underline' | 'pills' | 'segmented';

export interface TabsBarOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  panelId?: string;
}

export interface TabsBarProps<T extends string> {
  value: T;
  options: readonly TabsBarOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: TabsBarVariant;
  /**
   * Desktop layout: tabs share the full row width equally (md and up) instead
   * of clustering at the start. On mobile the strip still scrolls horizontally.
   */
  fill?: boolean;
  /** Keeps the strip pinned under the app header while the page scrolls. */
  sticky?: boolean;
  idPrefix?: string;
  className?: string;
  listClassName?: string;
  itemClassName?: string;
  activeItemClassName?: string;
  inactiveItemClassName?: string;
}

/** Same offset the entity pages (store / profile) use to clear the app header. */
const STICKY_CLASSES =
  'sticky top-[var(--protected-header-offset,3.5rem)] z-20 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85';

const FILL_ITEM_CLASSES = 'md:flex-1';

const VARIANT_CLASSES: Record<TabsBarVariant, {
  list: string;
  item: string;
  active: string;
  inactive: string;
}> = {
  underline: {
    list: 'flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
    item: 'relative inline-flex min-h-[var(--touch-target)] shrink-0 snap-start items-center justify-center gap-2 whitespace-nowrap border-b-[3px] px-3.5 py-3 text-sm-tight font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 md:px-5 md:text-sm',
    active: 'border-primary font-extrabold text-primary',
    inactive: 'border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground',
  },
  pills: {
    list: 'flex min-w-0 gap-2 overflow-x-auto overscroll-x-contain pb-1',
    item: 'inline-flex min-h-[var(--touch-target)] shrink-0 items-center justify-center gap-2 rounded-full border px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
    active: 'border-primary/20 bg-primary-soft text-primary',
    inactive: 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground',
  },
  segmented: {
    list: 'flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain rounded-xl border border-border bg-muted/60 p-1',
    item: 'inline-flex min-h-[var(--touch-target)] shrink-0 flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
    active: 'bg-card text-foreground shadow-sm',
    inactive: 'text-muted-foreground hover:bg-card/60 hover:text-foreground',
  },
};

/**
 * Shared controlled tab strip for content tabs. It owns the visual variants,
 * roving tabIndex, RTL-aware arrow navigation and focus behavior. URL or local
 * state remains owned by the consuming feature.
 */
export function TabsBar<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'underline',
  fill = false,
  sticky = false,
  idPrefix,
  className,
  listClassName,
  itemClassName,
  activeItemClassName,
  inactiveItemClassName,
}: TabsBarProps<T>) {
  const generatedId = useId().replace(/:/g, '');
  const prefix = idPrefix ?? `tabs-${generatedId}`;
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const styles = VARIANT_CLASSES[variant];
  const listRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(false);

  // VISUAL-BATCH2-02: scroll-edge fades. When the strip can scroll further
  // in a direction, a gradient mask marks it — previously the only cue was a
  // thin scrollbar (or none), and edge tabs looked fully visible while being
  // clipped. Tracked from scroll + resize so the fades disappear the moment
  // the strip fits.
  const [scrollEdges, setScrollEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const max = list.scrollWidth - list.clientWidth;
      if (max <= 1) {
        setScrollEdges((prev) => (prev.start || prev.end ? { start: false, end: false } : prev));
        return;
      }
      // Math.abs keeps this correct across RTL scroll-origin models.
      const x = Math.abs(list.scrollLeft);
      const next = { start: x > 1, end: x < max - 1 };
      setScrollEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    // jsdom (unit tests) and very old browsers have no ResizeObserver —
    // the scroll listener still covers user scrolling without it.
    if (typeof ResizeObserver === 'undefined') {
      return () => list.removeEventListener('scroll', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => {
      list.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);

  // Roving tabindex: normally the selected tab is the single tab stop.
  // When the selected tab is disabled that would leave every tab at
  // tabIndex -1 and make the whole tablist unreachable by keyboard
  // (WCAG 2.1.1), so fall back to the first enabled option.
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const tabbableIndex = selectedOption && !selectedOption.disabled
    ? selectedIndex
    : options.findIndex((option) => !option.disabled);

  // On narrow screens the strip scrolls; keep the active tab visible
  // (also when it is switched from outside, e.g. via a deep link).
  useEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const animate = mountedRef.current;
    mountedRef.current = true;
    if (!list || !active || list.scrollWidth <= list.clientWidth) return;
    // scrollIntoView handles RTL scroll origins; block:'nearest' never moves the page vertically.
    // First paint (deep link) jumps instantly; later changes animate.
    active.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: animate ? 'smooth' : 'auto' });
  }, [value]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const direction = event.currentTarget.closest('[dir]')?.getAttribute('dir') ?? 'rtl';
    const available = options
      .map((option, optionIndex) => ({ option, optionIndex }))
      .filter(({ option }) => !option.disabled);
    const position = available.findIndex(({ optionIndex }) => optionIndex === index);
    if (position < 0 || available.length < 2) return;

    let nextPosition = position;
    if (event.key === 'ArrowLeft') nextPosition = position + (direction === 'rtl' ? 1 : -1);
    else if (event.key === 'ArrowRight') nextPosition = position + (direction === 'rtl' ? -1 : 1);
    else if (event.key === 'Home') nextPosition = 0;
    else if (event.key === 'End') nextPosition = available.length - 1;
    else return;

    event.preventDefault();
    const next = available[(nextPosition + available.length) % available.length];
    if (!next) return;
    onChange(next.option.value);
    refs.current[next.optionIndex]?.focus();
  }

  return (
    <div className="relative">
      {/* Scroll-edge fades: solid page background over the clipped edge,
          fading toward the visible content. RTL: inline-start is the right
          edge, so the start fade runs leftward (bg-gradient-to-l). */}
      {scrollEdges.start ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 start-0 z-10 w-8 bg-gradient-to-l from-background to-transparent"
        />
      ) : null}
      {scrollEdges.end ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 end-0 z-10 w-8 bg-gradient-to-r from-background to-transparent"
        />
      ) : null}
      <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      data-tabs-variant={variant}
      className={cn(styles.list, sticky && STICKY_CLASSES, className, listClassName)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        const id = `${prefix}-tab-${option.value}`;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            id={id}
            aria-selected={selected}
            aria-controls={option.panelId}
            aria-disabled={option.disabled || undefined}
            disabled={option.disabled}
            tabIndex={index === tabbableIndex ? 0 : -1}
            ref={(node) => { refs.current[index] = node; }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            onClick={() => onChange(option.value)}
            className={cn(
              styles.item,
              fill && FILL_ITEM_CLASSES,
              selected ? styles.active : styles.inactive,
              itemClassName,
              selected ? activeItemClassName : inactiveItemClassName,
            )}
          >
            {option.icon ? <span className="inline-flex shrink-0" aria-hidden="true">{option.icon}</span> : null}
            <span className="whitespace-nowrap">{option.label}</span>
          </button>
        );
      })}
      </div>
    </div>
  );
}
