/**
 * __tests__/unit/lib/errorCodes.test.ts
 * The generated mirror of backend error codes: key/value contract,
 * uniqueness, frontend-only additions, and (when the monorepo checkout is
 * present) parity with the backend source of truth.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ErrorCode, FrontendOnlyErrorCode } from '@/lib/errorCodes';

describe('ErrorCode mirror', () => {
  const entries = Object.entries(ErrorCode);

  it('has a substantial catalogue', () => {
    expect(entries.length).toBeGreaterThan(200);
  });

  it('every value equals its key', () => {
    for (const [key, value] of entries) {
      expect(value).toBe(key);
    }
  });

  it('has no duplicate values', () => {
    expect(new Set(Object.values(ErrorCode)).size).toBe(entries.length);
  });

  it('uses SCREAMING_SNAKE_CASE keys throughout', () => {
    for (const key of Object.keys(ErrorCode)) {
      expect(key).toMatch(/^[A-Z0-9_]+$/);
    }
  });

  it('covers the transport-level codes other modules rely on', () => {
    expect(ErrorCode.VALIDATION_ERROR).toBe('VALIDATION_ERROR');
    expect(ErrorCode.UNAUTHORIZED).toBe('UNAUTHORIZED');
    expect(ErrorCode.FORBIDDEN).toBe('FORBIDDEN');
    expect(ErrorCode.RATE_LIMIT_EXCEEDED).toBe('RATE_LIMIT_EXCEEDED');
    expect(ErrorCode.INTERNAL_ERROR).toBe('INTERNAL_ERROR');
  });
});

describe('FrontendOnlyErrorCode', () => {
  it('keeps key === value', () => {
    for (const [key, value] of Object.entries(FrontendOnlyErrorCode)) {
      expect(value).toBe(key);
    }
  });

  it('does not collide with backend codes', () => {
    for (const value of Object.values(FrontendOnlyErrorCode)) {
      expect(Object.values(ErrorCode)).not.toContain(value);
    }
  });

  it('exposes the offline queue codes used by the mutation layer', () => {
    expect(FrontendOnlyErrorCode.NETWORK_ERROR).toBe('NETWORK_ERROR');
    expect(FrontendOnlyErrorCode.OFFLINE_QUEUED).toBe('OFFLINE_QUEUED');
    expect(FrontendOnlyErrorCode.QUEUE_STORE_FAILED).toBe('QUEUE_STORE_FAILED');
    expect(FrontendOnlyErrorCode.QUEUE_BODY_TOO_LARGE).toBe('QUEUE_BODY_TOO_LARGE');
  });
});

describe('backend parity', () => {
  const backendPath = resolve(__dirname, '../../../apps/api/src/shared/errors/errorCodes.ts');

  it('matches the backend ErrorCode catalogue when the monorepo is checked out', () => {
    if (!existsSync(backendPath)) {
      // Frontend-only checkout: the mirror cannot be compared; nothing to assert.
      expect(true).toBe(true);
      return;
    }
    const source = readFileSync(backendPath, 'utf8');
    const backendCodes = [...source.matchAll(/^\s*([A-Z0-9_]+):\s*'\1'/gm)].map((m) => m[1]);
    expect(backendCodes.length).toBeGreaterThan(200);
    expect(Object.keys(ErrorCode).sort()).toEqual(backendCodes.sort());
  });
});
