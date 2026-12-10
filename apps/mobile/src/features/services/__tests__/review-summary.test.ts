import { describe, expect, it } from 'vitest';
import { reviewCountLabel, summarizeReviewScores } from '../review-summary';

describe('summarizeReviewScores', () => {
  it('يحسب التوزيع والمتوسط', () => {
    const s = summarizeReviewScores([5, 4, 5, 3, 1, 5]);
    expect(s.total).toBe(6);
    expect(s.counts).toEqual([3, 1, 1, 0, 1]);
    expect(s.average).toBeCloseTo(23 / 6);
  });

  it('يتجاهل القيم غير الصالحة ويقرّب الكسور', () => {
    const s = summarizeReviewScores([null, undefined, NaN, 0, 6, 4.6]);
    expect(s.total).toBe(1);
    expect(s.counts).toEqual([1, 0, 0, 0, 0]);
  });

  it('يعيد صفرًا عند غياب المراجعات', () => {
    const s = summarizeReviewScores([]);
    expect(s.total).toBe(0);
    expect(s.average).toBe(0);
    expect(s.counts).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('reviewCountLabel', () => {
  it('يطابق الجمع العربي', () => {
    expect(reviewCountLabel(1)).toBe('استنادًا إلى مراجعة واحدة');
    expect(reviewCountLabel(2)).toBe('استنادًا إلى مراجعتين');
    expect(reviewCountLabel(5)).toBe('استنادًا إلى 5 مراجعات');
    expect(reviewCountLabel(11)).toBe('استنادًا إلى 11 مراجعة');
  });
});
