/**
 * __tests__/unit/lib/geo.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
  isUsableNearbyCoord,
  sanitizeDistanceKm,
  formatDistanceKm,
  MAX_SANE_DISTANCE_KM,
} from '@/lib/geo';
import {
  sanitizeDistanceKm as reExportedSanitize,
  formatDistanceKm as reExportedFormat,
} from '@/lib/distance';

describe('isUsableNearbyCoord', () => {
  it('accepts coordinates inside the Gaza box', () => {
    expect(isUsableNearbyCoord(31.5, 34.47)).toBe(true); // Gaza City
    expect(isUsableNearbyCoord(31.0, 34.0)).toBe(true); // edge of the margin
  });

  it('rejects non-finite and out-of-range coordinates', () => {
    expect(isUsableNearbyCoord(NaN, 34)).toBe(false);
    expect(isUsableNearbyCoord(31.5, Infinity)).toBe(false);
    expect(isUsableNearbyCoord(91, 34)).toBe(false);
    expect(isUsableNearbyCoord(31.5, 181)).toBe(false);
  });

  it('rejects coordinates outside the margin box', () => {
    expect(isUsableNearbyCoord(30.9, 34.5)).toBe(false);
    expect(isUsableNearbyCoord(32.1, 34.5)).toBe(false);
    expect(isUsableNearbyCoord(31.5, 33.9)).toBe(false);
    expect(isUsableNearbyCoord(31.5, 35.1)).toBe(false);
  });
});

describe('sanitizeDistanceKm', () => {
  it('passes through sane distances', () => {
    expect(sanitizeDistanceKm(0)).toBe(0);
    expect(sanitizeDistanceKm(12.34)).toBe(12.34);
    expect(sanitizeDistanceKm(MAX_SANE_DISTANCE_KM)).toBe(MAX_SANE_DISTANCE_KM);
  });

  it('rejects nullish, non-finite, negative and absurd values', () => {
    expect(sanitizeDistanceKm(null)).toBeNull();
    expect(sanitizeDistanceKm(undefined)).toBeNull();
    expect(sanitizeDistanceKm(NaN)).toBeNull();
    expect(sanitizeDistanceKm(-1)).toBeNull();
    expect(sanitizeDistanceKm(MAX_SANE_DISTANCE_KM + 0.01)).toBeNull();
  });
});

describe('formatDistanceKm', () => {
  it('formats sub-kilometer distances in meters', () => {
    expect(formatDistanceKm(0.5)).toBe('500 م');
    expect(formatDistanceKm(0.9994)).toBe('999 م');
  });

  it('formats larger distances in kilometers with one decimal', () => {
    expect(formatDistanceKm(1)).toBe('1.0 كم');
    expect(formatDistanceKm(12.34)).toBe('12.3 كم');
  });

  it('returns null for unsanitizable input', () => {
    expect(formatDistanceKm(null)).toBeNull();
    expect(formatDistanceKm(5000)).toBeNull();
  });
});

describe('lib/distance re-exports', () => {
  it('re-exports the geo helpers for legacy imports', () => {
    expect(reExportedSanitize).toBe(sanitizeDistanceKm);
    expect(reExportedFormat).toBe(formatDistanceKm);
  });
});
