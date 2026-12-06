/**
 * __tests__/unit/hooks/useUnifiedFilters.test.ts
 * The App Router adapter every list page uses: query reading, active
 * filter counting, URL commits (push/replace), debounced updates and
 * profile-driven key allowlisting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

let currentQuery = '';
const writeClientUrl = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(currentQuery),
}));
vi.mock('@/lib/urlWithParams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/urlWithParams')>();
  return { ...actual, writeClientUrl };
});

import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';

const setLocation = (url: string) => window.history.replaceState(null, '', url);
const lastCommit = () => writeClientUrl.mock.calls.at(-1) ?? [];

beforeEach(() => {
  currentQuery = '';
  writeClientUrl.mockReset();
  setLocation('/');
});
afterEach(() => vi.useRealTimers());

describe('reading', () => {
  it('exposes params, get and has from the current query string', () => {
    currentQuery = 'status=OPEN&q=هاتف';
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    expect(result.current.get('status')).toBe('OPEN');
    expect(result.current.get('q')).toBe('هاتف');
    expect(result.current.get('missing')).toBeNull();
    expect(result.current.has('q')).toBe(true);
    expect(result.current.has('missing')).toBe(false);
  });

  it('counts active filters with the supplied count config and ignores pagination', () => {
    currentQuery = 'status=OPEN&page=3&other=x';
    const { result } = renderHook(() =>
      useUnifiedFilters({ basePath: '/orders', count: { keys: ['status'] } }));
    expect(result.current.activeCount).toBe(1);
    expect(result.current.hasActiveFilters).toBe(true);
  });

  it('reports zero active filters when no config keys are populated', () => {
    currentQuery = 'page=2';
    const { result } = renderHook(() =>
      useUnifiedFilters({ basePath: '/orders', count: { keys: ['status'] } }));
    expect(result.current.activeCount).toBe(0);
    expect(result.current.hasActiveFilters).toBe(false);
  });

  it('honours ignoredValues in the count config', () => {
    currentQuery = 'sort=newest&status=OPEN';
    const { result } = renderHook(() =>
      useUnifiedFilters({
        basePath: '/ads',
        count: { keys: ['sort', 'status'], ignoredValues: { sort: ['newest'] } },
      }));
    expect(result.current.activeCount).toBe(1);
  });
});

describe('committing', () => {
  it('update() commits a push URL with the new param and resets page', () => {
    setLocation('/ads?page=4');
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => { result.current.update('status', 'OPEN'); });
    const [url, mode] = lastCommit();
    expect(url).toBe('/ads?status=OPEN');
    expect(mode).toBe('push');
  });

  it('update() with mode replace commits a replace', () => {
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => { result.current.update('q', 'هاتف', { mode: 'replace' }); });
    expect(lastCommit()[1]).toBe('replace');
    expect(lastCommit()[0]).toContain('q=%D9%87%D8%A7%D8%AA%D9%81');
  });

  it('a hook-level replace mode is the default for commits', () => {
    const { result } = renderHook(() =>
      useUnifiedFilters({ basePath: '/ads', mode: 'replace' }));
    act(() => { result.current.update('status', 'OPEN'); });
    expect(lastCommit()[1]).toBe('replace');
  });

  it('updateMany() merges several keys and removes null values from the live URL', () => {
    setLocation('/ads?status=OPEN&city=غزة&page=2');
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    let next!: URLSearchParams;
    act(() => { next = result.current.updateMany({ status: null, sort: 'newest' }); });
    const committed = lastCommit()[0] as string;
    expect(committed).toContain('sort=newest');
    expect(committed).not.toContain('status');
    expect(committed).not.toContain('page');
    expect(committed).toContain('city=');
    expect(next.get('sort')).toBe('newest');
    expect(next.get('status')).toBeNull();
  });

  it('remove() drops the given keys and resets pagination', () => {
    setLocation('/ads?status=OPEN&q=x&page=5');
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => { result.current.remove(['status']); });
    const committed = lastCommit()[0] as string;
    expect(committed).not.toContain('status');
    expect(committed).not.toContain('page');
    expect(committed).toContain('q=x');
  });

  it('clear() keeps only the preserved keys', () => {
    setLocation('/ads?status=OPEN&q=x&tab=mine');
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => { result.current.clear(['tab']); });
    expect(lastCommit()[0]).toBe('/ads?tab=mine');
  });

  it('drops keys outside the profile allowlist', () => {
    const { result } = renderHook(() =>
      useUnifiedFilters({ basePath: '/orders', profile: 'marketplaceOrders' }));
    act(() => { result.current.update('bogus', 'x'); });
    expect(lastCommit()[0]).toBe('/orders');
  });

  it('keeps profile keys plus page/limit inside the allowlist', () => {
    const { result } = renderHook(() =>
      useUnifiedFilters({ basePath: '/orders', profile: 'marketplaceOrders' }));
    act(() => { result.current.updateMany({ status: 'OPEN', page: 3 }); });
    const committed = lastCommit()[0] as string;
    expect(committed).toContain('status=OPEN');
    // updateFilterParams resets page by default even though it is allowed.
    expect(committed).not.toContain('page');
  });
});

describe('debouncing', () => {
  it('updateDebounced collapses rapid calls into one commit with the latest value', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => {
      result.current.updateDebounced('q', 'ه', 400);
      result.current.updateDebounced('q', 'هاتف', 400);
    });
    expect(writeClientUrl).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(450); });
    expect(writeClientUrl).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(lastCommit()[0])).toContain('q=هاتف');
  });

  it('cancelPending(key) stops that key\'s pending commit', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => {
      result.current.updateDebounced('q', 'x', 400);
      result.current.cancelPending('q');
    });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(writeClientUrl).not.toHaveBeenCalled();
  });

  it('cancelPending() with no key clears every pending commit', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => {
      result.current.updateDebounced('q', 'x', 400);
      result.current.updateDebounced('city', 'y', 400);
      result.current.cancelPending();
    });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(writeClientUrl).not.toHaveBeenCalled();
  });

  it('unmounting clears pending timers without committing', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useUnifiedFilters({ basePath: '/ads' }));
    act(() => { result.current.updateDebounced('q', 'x', 400); });
    unmount();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(writeClientUrl).not.toHaveBeenCalled();
  });
});
