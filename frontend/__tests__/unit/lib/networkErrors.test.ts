/**
 * __tests__/unit/lib/networkErrors.test.ts
 */
import { describe, it, expect } from 'vitest';
import { isNetworkFailure } from '@/lib/networkErrors';

describe('isNetworkFailure', () => {
  it('rejects non-objects and nullish values', () => {
    expect(isNetworkFailure(null)).toBe(false);
    expect(isNetworkFailure(undefined)).toBe(false);
    expect(isNetworkFailure('ERR_NETWORK')).toBe(false);
    expect(isNetworkFailure(42)).toBe(false);
  });

  it('is false when an HTTP response exists, whatever the code', () => {
    expect(isNetworkFailure({ response: { status: 500 }, code: 'ERR_NETWORK' })).toBe(false);
    expect(isNetworkFailure({ response: {}, statusCode: 0 })).toBe(false);
  });

  it('is true for the app-specific offline statusCode 0', () => {
    expect(isNetworkFailure({ statusCode: 0 })).toBe(true);
  });

  it.each(['NETWORK_ERROR', 'ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'])(
    'is true for axios code %s',
    (code) => {
      expect(isNetworkFailure({ code })).toBe(true);
    },
  );

  it('is true when a request was sent but no response came back', () => {
    expect(isNetworkFailure({ request: {} })).toBe(true);
  });

  it('is false for an ordinary error object', () => {
    expect(isNetworkFailure(new Error('boom'))).toBe(false);
    expect(isNetworkFailure({ code: 'SOMETHING_ELSE' })).toBe(false);
  });
});
