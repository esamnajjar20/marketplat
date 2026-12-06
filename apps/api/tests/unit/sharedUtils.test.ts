import { asPlainObject } from '../../src/shared/utils/asPlainObject';
import { sleep } from '../../src/shared/utils/sleep';
import { generateStoreSlug, withSlugSuffix } from '../../src/shared/utils/slugify';
import { availabilityForStock, LOW_STOCK_THRESHOLD } from '../../src/shared/utils/stockAvailability';
import { safeTokenEquals } from '../../src/shared/utils/timingSafe';
import {
  MARKET_TZ,
  getZonedParts,
  zonedTimeToUtc,
  addDaysToDateStr,
  weekdayKeyForDateStr,
  workingWindowUtc,
  isOpenAt,
  fitsWorkingHours,
} from '../../src/shared/utils/marketTime';

describe('asPlainObject', () => {
  it('accepts plain objects', () => {
    expect(asPlainObject({ a: 1 })).toEqual({ a: 1 });
    expect(asPlainObject({})).toEqual({});
  });
  it('rejects arrays, null and primitives', () => {
    expect(asPlainObject([1, 2])).toBeNull();
    expect(asPlainObject(null)).toBeNull();
    expect(asPlainObject(undefined)).toBeNull();
    expect(asPlainObject('x')).toBeNull();
    expect(asPlainObject(42)).toBeNull();
  });
});

describe('sleep', () => {
  it('resolves after roughly the requested time', async () => {
    const start = Date.now();
    await sleep(30);
    expect(Date.now() - start).toBeGreaterThanOrEqual(25);
  });
});

describe('generateStoreSlug', () => {
  it('lowercases and hyphenates non-letter runs', () => {
    expect(generateStoreSlug('My Cool Store!')).toBe('my-cool-store');
  });
  it('keeps Arabic letters', () => {
    expect(generateStoreSlug('متجر الأقصى')).toBe('متجر-الأقصى');
  });
  it('trims leading/trailing hyphens', () => {
    expect(generateStoreSlug('  --Shop--  ')).toBe('shop');
  });
  it('falls back to "store" for all-punctuation names', () => {
    expect(generateStoreSlug('!!!')).toBe('store');
    expect(generateStoreSlug('   ')).toBe('store');
  });
  it('caps length at 80 chars', () => {
    expect(generateStoreSlug('a'.repeat(200)).length).toBeLessThanOrEqual(80);
  });
});

describe('withSlugSuffix', () => {
  it('appends a 4-char suffix', () => {
    const s = withSlugSuffix('shop');
    expect(s).toMatch(/^shop-[a-z0-9]{4}$/);
  });
  it('produces distinct suffixes', () => {
    expect(withSlugSuffix('shop')).not.toBe(withSlugSuffix('shop'));
  });
});

describe('availabilityForStock', () => {
  it('maps quantities to availability', () => {
    expect(availabilityForStock(0)).toBe('OUT_OF_STOCK');
    expect(availabilityForStock(-3)).toBe('OUT_OF_STOCK');
    expect(availabilityForStock(1)).toBe('LIMITED');
    expect(availabilityForStock(LOW_STOCK_THRESHOLD)).toBe('LIMITED');
    expect(availabilityForStock(LOW_STOCK_THRESHOLD + 1)).toBe('IN_STOCK');
  });
});

describe('safeTokenEquals', () => {
  it('true for equal strings', () => {
    expect(safeTokenEquals('secret-token', 'secret-token')).toBe(true);
  });
  it('false for different strings of equal length', () => {
    expect(safeTokenEquals('aaaaaaaa', 'aaaaaaab')).toBe(false);
  });
  it('false for different lengths', () => {
    expect(safeTokenEquals('short', 'short-longer')).toBe(false);
  });
});

describe('marketTime', () => {
  // 2026-12-06 is a Sunday. Asia/Gaza is UTC+2 in December (no DST).
  const sunMorningUtc = new Date(Date.UTC(2026, 11, 6, 8, 0)); // 10:00 in Gaza

  it('getZonedParts returns Gaza wall-clock parts', () => {
    const p = getZonedParts(sunMorningUtc);
    expect(p.dateStr).toBe('2026-12-06');
    expect(p.hhmm).toBe('10:00');
    expect(p.weekday).toBe(0); // Sunday
  });

  it('zonedTimeToUtc round-trips a Gaza wall time', () => {
    expect(zonedTimeToUtc('2026-12-06', '10:00').toISOString()).toBe('2026-12-06T08:00:00.000Z');
  });

  it('addDaysToDateStr handles month boundaries', () => {
    expect(addDaysToDateStr('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToDateStr('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('weekdayKeyForDateStr maps dates to keys', () => {
    expect(weekdayKeyForDateStr('2026-12-06')).toBe('sun');
    expect(weekdayKeyForDateStr('2026-12-07')).toBe('mon');
  });

  it('workingWindowUtc covers same-day and overnight windows', () => {
    const sameDay = workingWindowUtc('2026-12-06', { open: '09:00', close: '17:00' });
    expect(sameDay.start.toISOString()).toBe('2026-12-06T07:00:00.000Z');
    expect(sameDay.end.toISOString()).toBe('2026-12-06T15:00:00.000Z');
    const overnight = workingWindowUtc('2026-12-06', { open: '18:00', close: '02:00' });
    expect(overnight.start.toISOString()).toBe('2026-12-06T16:00:00.000Z');
    expect(overnight.end.toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  it('isOpenAt returns null when hours were never configured', () => {
    expect(isOpenAt(null, sunMorningUtc)).toBeNull();
    expect(isOpenAt(undefined, sunMorningUtc)).toBeNull();
    expect(isOpenAt('not-an-object', sunMorningUtc)).toBeNull();
  });

  it('isOpenAt handles a normal same-day window', () => {
    const hours = { sun: { open: '09:00', close: '17:00' } };
    expect(isOpenAt(hours, sunMorningUtc)).toBe(true); // 10:00 inside
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 6, 16, 0)))).toBe(false); // 18:00 outside
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 7, 8, 0)))).toBe(false); // Monday: no hours
  });

  it('isOpenAt handles overnight windows on both sides of midnight', () => {
    const hours = { sun: { open: '18:00', close: '02:00' } };
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 6, 20, 0)))).toBe(true); // 22:00 Sun
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 6, 23, 30)))).toBe(true); // 01:30 Mon (tail)
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 7, 1, 0)))).toBe(false); // 03:00 Mon (past tail)
    expect(isOpenAt(hours, new Date(Date.UTC(2026, 11, 6, 8, 0)))).toBe(false); // 10:00 Sun (before open)
  });

  it('fitsWorkingHours accepts a range inside a window and rejects outside', () => {
    const hours = { sun: { open: '09:00', close: '17:00' } };
    const start = new Date(Date.UTC(2026, 11, 6, 8, 0)); // 10:00 Gaza
    const okEnd = new Date(Date.UTC(2026, 11, 6, 10, 0)); // 12:00 Gaza
    const lateEnd = new Date(Date.UTC(2026, 11, 6, 16, 0)); // 18:00 Gaza
    expect(fitsWorkingHours(hours, start, okEnd)).toBe(true);
    expect(fitsWorkingHours(hours, start, lateEnd)).toBe(false);
    expect(fitsWorkingHours(null, start, okEnd)).toBe(false);
  });

  it('fitsWorkingHours honors overnight windows', () => {
    const hours = { sun: { open: '18:00', close: '02:00' } };
    const start = new Date(Date.UTC(2026, 11, 6, 17, 0)); // 19:00 Sun Gaza
    const end = new Date(Date.UTC(2026, 11, 6, 22, 0)); // 00:00 Mon Gaza
    expect(fitsWorkingHours(hours, start, end)).toBe(true);
  });

  it('MARKET_TZ is the Gaza market timezone', () => {
    expect(MARKET_TZ).toBe('Asia/Gaza');
  });
});
