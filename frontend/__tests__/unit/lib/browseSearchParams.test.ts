import { describe, expect, it } from 'vitest';
import {
  SSR_BROWSE_PAGE_SIZE,
  SSR_BROWSE_REVALIDATE_SECONDS,
  SSR_BROWSE_MAX_CACHE_AGE_MS,
  getBrowseParam,
  getBrowseNumber,
  serializeBrowseSearchParams,
  parseBrowseSearchParams,
  canonicalBrowseSearchParams,
} from '@/lib/browseSearchParams';

describe('SSR constants', () => {
  it('keeps the deterministic SSR page size and cache age in sync', () => {
    expect(SSR_BROWSE_PAGE_SIZE).toBe(10);
    expect(SSR_BROWSE_REVALIDATE_SECONDS).toBe(60);
    expect(SSR_BROWSE_MAX_CACHE_AGE_MS).toBe(60_000);
  });
});

describe('getBrowseParam', () => {
  it('returns plain string values', () => {
    expect(getBrowseParam({ city: 'غزة' }, 'city')).toBe('غزة');
  });
  it('returns the first entry of an array', () => {
    expect(getBrowseParam({ tag: ['a', 'b'] }, 'tag')).toBe('a');
  });
  it('returns undefined for missing, undefined, empty string or empty array', () => {
    expect(getBrowseParam({}, 'x')).toBeUndefined();
    expect(getBrowseParam({ x: undefined }, 'x')).toBeUndefined();
    expect(getBrowseParam({ x: '' }, 'x')).toBeUndefined();
    expect(getBrowseParam({ x: [] }, 'x')).toBeUndefined();
  });
});

describe('getBrowseNumber', () => {
  it('parses numeric strings', () => {
    expect(getBrowseNumber({ page: '3' }, 'page')).toBe(3);
  });
  it('returns undefined for missing or non-numeric values', () => {
    expect(getBrowseNumber({}, 'page')).toBeUndefined();
    expect(getBrowseNumber({ page: 'abc' }, 'page')).toBeUndefined();
  });
});

describe('serializeBrowseSearchParams', () => {
  it('skips undefined values and serializes the rest', () => {
    const out = serializeBrowseSearchParams({ a: '1', b: undefined, c: 'x' });
    expect(out).toContain('a=1');
    expect(out).toContain('c=x');
    expect(out).not.toContain('b=');
  });
  it('repeats array values under the same key', () => {
    const out = serializeBrowseSearchParams({ tag: ['a', 'b'] });
    expect(out).toBe('tag=a&tag=b');
  });
  it('returns an empty string when nothing is set', () => {
    expect(serializeBrowseSearchParams({})).toBe('');
  });
});

describe('parseBrowseSearchParams', () => {
  it('parses single values as strings', () => {
    expect(parseBrowseSearchParams('a=1')).toEqual({ a: '1' });
  });
  it('collects repeated keys into arrays preserving order', () => {
    expect(parseBrowseSearchParams('tag=a&tag=b')).toEqual({ tag: ['a', 'b'] });
  });
  it('round-trips with serializeBrowseSearchParams', () => {
    const original = { q: 'هاتف', tag: ['x', 'y'], page: '2' };
    const serialized = serializeBrowseSearchParams(original);
    expect(parseBrowseSearchParams(serialized)).toEqual(original);
  });
  it('handles a leading question mark', () => {
    expect(parseBrowseSearchParams('?a=1')).toEqual({ a: '1' });
  });
});

describe('canonicalBrowseSearchParams', () => {
  it('normalizes key ordering so equivalent params compare equal', () => {
    const a = canonicalBrowseSearchParams({ b: '2', a: '1' });
    const b = canonicalBrowseSearchParams({ a: '1', b: '2' });
    expect(a).toBe(b);
  });
  it('keeps duplicate-value order stable for the same key', () => {
    const a = canonicalBrowseSearchParams({ tag: ['x', 'y'] });
    const b = canonicalBrowseSearchParams({ tag: ['y', 'x'] });
    expect(a).not.toBe(b);
  });
  it('accepts URLSearchParams input', () => {
    const usp = new URLSearchParams('b=2&a=1');
    expect(canonicalBrowseSearchParams(usp)).toBe(canonicalBrowseSearchParams({ a: '1', b: '2' }));
  });
  it('skips undefined values', () => {
    expect(canonicalBrowseSearchParams({ a: '1', b: undefined })).toBe(canonicalBrowseSearchParams({ a: '1' }));
  });
  it('distinguishes different values', () => {
    expect(canonicalBrowseSearchParams({ a: '1' })).not.toBe(canonicalBrowseSearchParams({ a: '2' }));
  });
});
