/**
 * MOBILE-OFFLINE-ERROR-01: classify whether a thrown error is a network
 * transport failure rather than an app bug. Mirrors the web's
 * NETWORK-ERROR-FILTER-01 set (lib/globalErrorHandlers.ts) plus the
 * React Native / iOS variants, so the root ErrorBoundary can show the
 * offline-specific notice instead of the generic "unexpected error"
 * copy when the real cause is a dropped connection.
 *
 * A real 4xx/5xx is NOT matched here: those come back as Error objects
 * with status codes and server messages, not transport TypeErrors.
 */
const NETWORK_ERROR_PATTERNS: readonly string[] = [
  'Network request failed', // React Native / some WebView builds
  'Failed to fetch', // Chrome/Edge/Firefox fetch()
  'NetworkError when attempting to fetch', // Firefox
  'Load failed', // Safari
  'The Internet connection appears to be offline', // iOS Safari / WKWebView
  'network timeout',
  'timed out',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
];

export function isNetworkErrorMessage(message: unknown): boolean {
  if (typeof message !== 'string' || message.length === 0) return false;
  const lower = message.toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => lower.includes(pattern.toLowerCase()));
}
