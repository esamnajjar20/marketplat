/**
 * __tests__/unit/hooks/useIsNativeApp.test.ts
 * Sync native-shell detection from the DOM markers CapacitorBootstrap sets.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useIsNativeApp } from '@/hooks/useIsNativeApp';

afterEach(() => {
  delete document.documentElement.dataset.appMode;
  document.documentElement.classList.remove('is-native-app');
});

describe('useIsNativeApp', () => {
  it('is false in a plain browser', async () => {
    const { result } = renderHook(() => useIsNativeApp());
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('detects data-app-mode="native"', async () => {
    document.documentElement.dataset.appMode = 'native';
    const { result } = renderHook(() => useIsNativeApp());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('detects the is-native-app class', async () => {
    document.documentElement.classList.add('is-native-app');
    const { result } = renderHook(() => useIsNativeApp());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('re-reads after the bootstrap timeout so a late attribute is picked up', async () => {
    const { result } = renderHook(() => useIsNativeApp());
    expect(result.current).toBe(false);
    // Bootstrap sets the marker slightly after first paint.
    document.documentElement.dataset.appMode = 'native';
    await waitFor(() => expect(result.current).toBe(true));
  });
});
