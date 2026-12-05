/**
 * Merge into lib/runtime/navigation.ts — replace applyNativeChrome.
 * Theme-aware status bar (Phase 6).
 */

import { isNativePlatform } from '@/lib/capacitor/platform';

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}



/** Call when theme toggles while running inside the native shell. */
export async function syncNativeStatusBarTheme(): Promise<void> {
  if (!(await isNativePlatform())) return;
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    const dark = isDarkTheme();
    void StatusBar.setBackgroundColor({ color: dark ? '#1a1a1a' : '#2F5D45' });
    void StatusBar.setStyle({ style: Style.Light });
  } catch {
    /* ignore */
  }
}
