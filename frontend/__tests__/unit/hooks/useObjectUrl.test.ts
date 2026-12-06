/**
 * __tests__/unit/hooks/useObjectUrl.test.ts
 * Blob-URL ownership: create in effect, revoke on change/unmount, never
 * render a URL whose blob was replaced.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useObjectUrl } from '@/hooks/useObjectUrl';

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

beforeEach(() => {
  createObjectURL.mockReset().mockImplementation((b: Blob) => `blob:mock-${b.size}-${Math.random().toString(36).slice(2, 6)}`);
  revokeObjectURL.mockReset();
  vi.stubGlobal('URL', Object.assign(function () {}, { createObjectURL, revokeObjectURL }));
});
afterEach(() => vi.unstubAllGlobals());

describe('useObjectUrl', () => {
  it('is null without a blob', async () => {
    const { result } = renderHook(() => useObjectUrl(null));
    expect(result.current).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('creates a URL for a blob and revokes it on unmount', async () => {
    const blob = new Blob(['hello']);
    const { result, unmount } = renderHook(() => useObjectUrl(blob));
    await waitFor(() => expect(result.current).toMatch(/^blob:mock-/));
    const url = result.current!;
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);
  });

  it('revokes the old URL when the blob changes and never serves a stale one', async () => {
    const first = new Blob(['one']);
    const second = new Blob(['two!!']);
    const { result, rerender } = renderHook(({ blob }) => useObjectUrl(blob), { initialProps: { blob: first as Blob | null } });
    await waitFor(() => expect(result.current).not.toBeNull());
    const firstUrl = result.current!;
    rerender({ blob: second });
    await waitFor(() => expect(result.current).not.toBe(firstUrl));
    expect(revokeObjectURL).toHaveBeenCalledWith(firstUrl);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('returns null when createObjectURL throws', async () => {
    createObjectURL.mockImplementation(() => { throw new Error('unsupported'); });
    const { result } = renderHook(() => useObjectUrl(new Blob(['x'])));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});
