import { describe, expect, it } from 'vitest';
import { isNetworkErrorMessage } from '@/lib/network-error';
import { COPY } from '@/lib/copy';

describe('isNetworkErrorMessage (MOBILE-OFFLINE-ERROR-01)', () => {
  it('matches the React Native fetch failure', () => {
    expect(isNetworkErrorMessage('Network request failed')).toBe(true);
  });

  it('matches the web transport failure set', () => {
    expect(isNetworkErrorMessage('TypeError: Failed to fetch')).toBe(true);
    expect(isNetworkErrorMessage('NetworkError when attempting to fetch resource.')).toBe(true);
    expect(isNetworkErrorMessage('Load failed')).toBe(true);
  });

  it('matches iOS / timeout / socket variants case-insensitively', () => {
    expect(isNetworkErrorMessage('The Internet connection appears to be offline.')).toBe(true);
    expect(isNetworkErrorMessage('request Timed Out after 10000ms')).toBe(true);
    expect(isNetworkErrorMessage('Error: connect ETIMEDOUT 10.0.0.1:443')).toBe(true);
    expect(isNetworkErrorMessage('read ECONNRESET')).toBe(true);
    expect(isNetworkErrorMessage('getaddrinfo ENOTFOUND api.example.com')).toBe(true);
  });

  it('does not match app bugs or server errors', () => {
    expect(isNetworkErrorMessage('Cannot read properties of undefined')).toBe(false);
    expect(isNetworkErrorMessage('Request failed with status code 500')).toBe(false);
    expect(isNetworkErrorMessage('Invalid credentials')).toBe(false);
  });

  it('handles missing or non-string input', () => {
    expect(isNetworkErrorMessage(undefined)).toBe(false);
    expect(isNetworkErrorMessage(null)).toBe(false);
    expect(isNetworkErrorMessage('')).toBe(false);
    expect(isNetworkErrorMessage(42)).toBe(false);
  });
});

describe('offline error boundary copy', () => {
  it('matches the web OfflineErrorNotice wording', () => {
    expect(COPY.offlineErrorTitle).toBe('لا يتوفر اتصال بالإنترنت');
    expect(COPY.offlineErrorHint).toBe(
      'تحقّق من اتصالك بالشبكة ثم حاول مجدداً. أي بيانات محفوظة محلياً ستبقى كما هي.',
    );
  });
});
