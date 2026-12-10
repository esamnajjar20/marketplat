/**
 * ملخص توزيع التقييمات بالنجوم — يُحسب في العميل من المراجعات المحمّلة.
 * دالة نقية لتسهيل اختبارها؛ لا تعتمد على React.
 */
export type ReviewSummary = {
  total: number;
  /** متوسط النجوم (0-5)، صفر عند غياب المراجعات. */
  average: number;
  /** عدد المراجعات لكل درجة: counts[0] لخمس نجوم … counts[4] لنجمة واحدة. */
  counts: [number, number, number, number, number];
};

export function summarizeReviewScores(scores: Array<number | null | undefined>): ReviewSummary {
  const counts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let total = 0;
  let sum = 0;
  for (const raw of scores) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const score = Math.round(raw);
    if (score < 1 || score > 5) continue;
    counts[5 - score] += 1;
    total += 1;
    sum += score;
  }
  return { total, average: total === 0 ? 0 : sum / total, counts };
}

/** صيغة «استنادًا إلى N مراجعة» مع مطابقة الجمع العربي. */
export function reviewCountLabel(total: number): string {
  if (total === 1) return 'استنادًا إلى مراجعة واحدة';
  if (total === 2) return 'استنادًا إلى مراجعتين';
  if (total <= 10) return `استنادًا إلى ${total} مراجعات`;
  return `استنادًا إلى ${total} مراجعة`;
}
