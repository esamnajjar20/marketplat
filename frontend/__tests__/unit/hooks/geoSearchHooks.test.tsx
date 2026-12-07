import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { PROGRESSIVE_RADIUS_KM } from '@/lib/progressiveRadius';

const m = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('@/api/search.api', () => ({ searchApi: { search: m.search } }));

import { useSequentialGeoSearch } from '@/hooks/queries/useSequentialGeoSearch';
import { useProgressiveSearchRadius } from '@/hooks/queries/useProgressiveSearchRadius';

function wrap() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
const reply = (n: number) => ({ data: { data: { items: Array.from({ length: n }, (_, i) => ({ id: String(i) })), meta: { total: n } } } });

describe('useSequentialGeoSearch', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does nothing without coordinates or when disabled', () => {
    const { result } = renderHook(() => useSequentialGeoSearch({ enabled: true }), { wrapper: wrap() });
    expect(result.current).toMatchObject({ isLoading: false, settled: true, radiusKm: null, items: [] });
    expect(m.search).not.toHaveBeenCalled();
    expect(typeof result.current.refetch).toBe('function');
  });

  it('accepts the first radius when there are enough results', async () => {
    m.search.mockResolvedValue(reply(50));
    const { result } = renderHook(
      () => useSequentialGeoSearch({ enabled: true, lat: 31.5, lng: 34.4, minAccept: 3 }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.radiusKm).toBe(PROGRESSIVE_RADIUS_KM[0]);
    expect(result.current.items).toHaveLength(50);
    expect(result.current.total).toBe(50);
    expect(m.search).toHaveBeenCalledTimes(1);
    expect(m.search.mock.calls[0][0]).toMatchObject({ sort: 'distance', radius: PROGRESSIVE_RADIUS_KM[0] });
  });

  it('expands radius step by step until it finds enough results', async () => {
    m.search.mockImplementation(async (p: { radius: number }) => reply(p.radius >= PROGRESSIVE_RADIUS_KM[2] ? 10 : 0));
    const { result } = renderHook(
      () => useSequentialGeoSearch({ enabled: true, lat: 1, lng: 2, minAccept: 5 }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.radiusKm).toBe(PROGRESSIVE_RADIUS_KM[2]);
    const radii = m.search.mock.calls.map((c) => c[0].radius);
    expect(radii.slice(0, 3)).toEqual(PROGRESSIVE_RADIUS_KM.slice(0, 3));
  });

  it('settles at the last radius when nothing is found', async () => {
    m.search.mockResolvedValue(reply(0));
    const { result } = renderHook(
      () => useSequentialGeoSearch({ enabled: true, lat: 1, lng: 2, minAccept: 5 }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.settled).toBe(true), { timeout: 4000 });
    expect(result.current.radiusKm).toBe(PROGRESSIVE_RADIUS_KM[PROGRESSIVE_RADIUS_KM.length - 1]);
  });

  it('settles with an error flag when the request fails', async () => {
    m.search.mockRejectedValue(new Error('net'));
    const { result } = renderHook(
      () => useSequentialGeoSearch({ enabled: true, lat: 1, lng: 2 }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.settled).toBe(true);
    expect(result.current.radiusKm).toBeNull();
  });
});

describe('useProgressiveSearchRadius', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses an explicit radius without probing', () => {
    const { result } = renderHook(() => useProgressiveSearchRadius({ enabled: true, lat: 1, lng: 2, explicitRadius: 7 }), { wrapper: wrap() });
    expect(result.current).toEqual({ isLoading: false, radiusKm: 7, resolved: true });
    expect(m.search).not.toHaveBeenCalled();
  });

  it('does not probe when disabled, without coordinates, or with a city', () => {
    for (const args of [
      { enabled: false, lat: 1, lng: 2 },
      { enabled: true },
      { enabled: true, lat: 1, lng: 2, city: 'غزة' },
    ]) {
      const { result } = renderHook(() => useProgressiveSearchRadius(args), { wrapper: wrap() });
      expect(result.current).toEqual({ isLoading: false, radiusKm: null, resolved: true });
    }
    expect(m.search).not.toHaveBeenCalled();
  });

  it('probes and resolves a radius when coordinates are available', async () => {
    m.search.mockResolvedValue(reply(40));
    const { result } = renderHook(() => useProgressiveSearchRadius({ enabled: true, lat: 1, lng: 2 }), { wrapper: wrap() });
    expect(result.current.resolved).toBe(false);
    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(result.current.radiusKm).toBe(PROGRESSIVE_RADIUS_KM[0]);
  });

  it('treats NaN explicit radius as absent', () => {
    const { result } = renderHook(() => useProgressiveSearchRadius({ enabled: false, explicitRadius: Number.NaN }), { wrapper: wrap() });
    expect(result.current.radiusKm).toBeNull();
  });
});
