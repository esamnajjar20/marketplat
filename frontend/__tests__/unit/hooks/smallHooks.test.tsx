import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({
  hidden: false,
  user: null as null | { id: string },
  mounted: true,
  flagOn: true,
}));
vi.mock('@/hooks/useScrollDirection', () => ({ useScrollDirection: () => ({ hidden: h.hidden }) }));
vi.mock('@/hooks/useMounted', () => ({ useMounted: () => h.mounted }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: h.user }),
  selectUser: (s: { user: unknown }) => s.user,
}));
vi.mock('@/lib/publicFeatureFlags', () => ({ isPublicFeatureFlagEnabled: () => h.flagOn }));

import { useStickyCtaVisible } from '@/hooks/useStickyCtaVisible';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { useIsSelf } from '@/hooks/useIsSelf';
import { usePublicFeatureFlag } from '@/hooks/usePublicFeatureFlag';
import { useQueryIdSetMembership } from '@/hooks/queries/sharedIdSetStore';

function wrapperFor(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe('useStickyCtaVisible', () => {
  it('returns hidden classes when scrolling down', () => {
    h.hidden = true;
    const { result } = renderHook(() => useStickyCtaVisible());
    expect(result.current.hidden).toBe(true);
    expect(result.current.hiddenClass).toContain('pointer-events-none');
    expect(result.current.transitionClass).toContain('transition-transform');
  });
  it('returns visible class otherwise', () => {
    h.hidden = false;
    const { result } = renderHook(() => useStickyCtaVisible());
    expect(result.current.hiddenClass).toBe('translate-y-0');
  });
});

describe('useUnsavedChangesWarning', () => {
  it('registers beforeunload only when enabled and cleans up', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { rerender, unmount } = renderHook(({ on }) => useUnsavedChangesWarning(on, 'msg'), { initialProps: { on: false } });
    expect(add.mock.calls.some((c) => c[0] === 'beforeunload')).toBe(false);
    rerender({ on: true });
    const call = add.mock.calls.find((c) => c[0] === 'beforeunload')!;
    const event = { preventDefault: vi.fn(), returnValue: '' } as unknown as BeforeUnloadEvent;
    (call[1] as (e: BeforeUnloadEvent) => void)(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.returnValue).toBe('msg');
    unmount();
    expect(remove.mock.calls.some((c) => c[0] === 'beforeunload')).toBe(true);
    add.mockRestore(); remove.mockRestore();
  });
});

describe('useIsSelf', () => {
  beforeEach(() => { h.user = { id: 'u1' }; h.mounted = true; });
  it('is true for the signed-in user', () => {
    expect(renderHook(() => useIsSelf('u1')).result.current).toBe(true);
  });
  it('is false for other users, missing ids, or before mount', () => {
    expect(renderHook(() => useIsSelf('u2')).result.current).toBe(false);
    expect(renderHook(() => useIsSelf(null)).result.current).toBe(false);
    h.mounted = false;
    expect(renderHook(() => useIsSelf('u1')).result.current).toBe(false);
  });
});

describe('usePublicFeatureFlag', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  function mockFetch(body: unknown, ok = true) {
    globalThis.fetch = vi.fn(async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
  }
  const mk = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

  it('returns the fallback until flags load, then evaluates the flag', async () => {
    h.flagOn = true;
    mockFetch({ ok: true, flags: { PUBLIC_X: { enabled: true, rolloutPercent: 100 }, SECRET: { enabled: true, rolloutPercent: 100 } } });
    const { result } = renderHook(() => usePublicFeatureFlag('PUBLIC_X', false, 'u1'), { wrapper: wrapperFor(mk()) });
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('keeps the fallback for unknown flags and failed responses', async () => {
    mockFetch({ ok: true, flags: { PUBLIC_X: { enabled: true, rolloutPercent: 150 } } });
    const { result } = renderHook(() => usePublicFeatureFlag('PUBLIC_X', true), { wrapper: wrapperFor(mk()) });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(result.current).toBe(true);
    mockFetch({ ok: false }, false);
    const r2 = renderHook(() => usePublicFeatureFlag('PUBLIC_Y', false), { wrapper: wrapperFor(mk()) });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(r2.result.current).toBe(false);
  });
});

describe('useQueryIdSetMembership', () => {
  const key = ['favorites', 'ids'];
  it('reflects membership and reacts to cache updates', async () => {
    const qc = new QueryClient();
    qc.setQueryData(key, new Set(['a']));
    const { result } = renderHook(() => useQueryIdSetMembership(qc, key, 'b', true));
    expect(result.current).toBe(false);
    act(() => { qc.setQueryData(key, new Set(['a', 'b'])); });
    await waitFor(() => expect(result.current).toBe(true));
    act(() => { qc.setQueryData(['other'], new Set(['b'])); });
    expect(result.current).toBe(true);
  });
  it('is always false when disabled and cleans up on unmount', () => {
    const qc = new QueryClient();
    qc.setQueryData(key, new Set(['a']));
    const off = renderHook(() => useQueryIdSetMembership(qc, key, 'a', false));
    expect(off.result.current).toBe(false);
    const on = renderHook(() => useQueryIdSetMembership(qc, key, 'a', true));
    expect(on.result.current).toBe(true);
    on.unmount();
    off.unmount();
  });
});
