/**
 * Unit tests for useScrollRestore: per-URL scroll memory.
 * Place under: frontend/__tests__/hooks/useScrollRestore.test.tsx
 * Run: npx vitest run __tests__/hooks/useScrollRestore.test.tsx
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mockPathname = vi.hoisted(() => ({ value: '/ads' }));

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname.value,
}));

import { useScrollRestore } from '@/hooks/useScrollRestore';

function setScrollY(y: number) {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true, writable: true });
}

beforeEach(() => {
  window.sessionStorage.clear();
  mockPathname.value = '/ads';
  setScrollY(0);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
    if (typeof opts === 'object' && opts && typeof opts.top === 'number') setScrollY(opts.top);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('restoration', () => {
  it('restores the saved position for the current path', () => {
    window.sessionStorage.setItem('marketplat:scroll:/ads', '400');
    renderHook(() => useScrollRestore(true, ''));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'auto' });
  });

  it('does nothing when no position was saved', () => {
    renderHook(() => useScrollRestore(true, ''));
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('ignores a non-positive saved value', () => {
    window.sessionStorage.setItem('marketplat:scroll:/ads', '0');
    renderHook(() => useScrollRestore(true, ''));
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('does not restore when disabled', () => {
    window.sessionStorage.setItem('marketplat:scroll:/ads', '400');
    renderHook(() => useScrollRestore(false, ''));
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('skips conversation routes entirely', () => {
    mockPathname.value = '/messages/abc';
    window.sessionStorage.setItem('marketplat:scroll:/messages/abc', '400');
    renderHook(() => useScrollRestore(true, ''));
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('keys the position by path AND search', () => {
    window.sessionStorage.setItem('marketplat:scroll:/ads?page=2', '700');
    renderHook(() => useScrollRestore(true, '?page=2'));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 700, behavior: 'auto' });
  });

  it('strips the Next.js _rsc param from the key', () => {
    window.sessionStorage.setItem('marketplat:scroll:/ads?page=2', '700');
    renderHook(() => useScrollRestore(true, '?page=2&_rsc=xyz'));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 700, behavior: 'auto' });
  });
});

describe('persistence', () => {
  it('saves the current position on unmount', () => {
    setScrollY(333);
    const { unmount } = renderHook(() => useScrollRestore(true, ''));
    unmount();
    expect(window.sessionStorage.getItem('marketplat:scroll:/ads')).toBe('333');
  });

  it('throttles scroll-event writes through requestAnimationFrame', () => {
    setScrollY(120);
    renderHook(() => useScrollRestore(true, ''));
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('scroll'));
    });
    expect(window.sessionStorage.getItem('marketplat:scroll:/ads')).toBe('120');
  });

  it('writes nothing on conversation routes', () => {
    mockPathname.value = '/messages';
    setScrollY(200);
    const { unmount } = renderHook(() => useScrollRestore(true, ''));
    unmount();
    expect(window.sessionStorage.getItem('marketplat:scroll:/messages')).toBeNull();
  });
});
