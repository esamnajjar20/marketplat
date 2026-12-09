import { describe, expect, it } from 'vitest';
import { viewsCountLabel } from '../result-count';

describe('viewsCountLabel', () => {
  it('uses the singular and dual forms for 1 and 2', () => {
    expect(viewsCountLabel(1)).toBe('مشاهدة واحدة');
    expect(viewsCountLabel(2)).toBe('مشاهدتان');
  });

  it('uses the plural form for 3 to 10', () => {
    expect(viewsCountLabel(3)).toBe('3 مشاهدات');
    expect(viewsCountLabel(10)).toBe('10 مشاهدات');
  });

  it('uses the singular form for 11 and above', () => {
    expect(viewsCountLabel(11)).toBe('11 مشاهدة');
    expect(viewsCountLabel(250)).toBe('250 مشاهدة');
  });

  it('treats zero, negatives and non-finite input as zero', () => {
    expect(viewsCountLabel(0)).toBe('0 مشاهدة');
    expect(viewsCountLabel(-4)).toBe('0 مشاهدة');
    expect(viewsCountLabel(Number.NaN)).toBe('0 مشاهدة');
  });
});
