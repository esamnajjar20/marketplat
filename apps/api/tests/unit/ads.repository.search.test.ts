/**
 * Regression coverage for the ads search tsquery fallback.
 *
 * Bug: when analyzeSearchQuery returned tsQueryString=null (stop-words-only
 * or punctuation-only input), findMany fell back to feeding the RAW search
 * text into to_tsquery('simple', ...). Punctuation-only queries ("!!!",
 * "&&&", "(:*") contain tsquery operators, so Postgres raised 42601
 * "syntax error in tsquery" and GET /ads?search=!!! / GET /ads/search?q=!!!
 * returned an unhandled 500. The fix uses plainto_tsquery for the fallback,
 * which accepts arbitrary text without throwing.
 */
import { adsRepository } from '../../src/modules/classifieds/ads/ads.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    ad: { findMany: jest.fn() },
  },
}));

const $queryRaw = prisma.$queryRaw as unknown as jest.Mock;

/** Recursively flatten the SQL text of a tagged-template $queryRaw call,
 * including nested Prisma.sql fragments (which carry the WHERE clause). */
function sqlTextOf(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'object') {
    const maybeSql = node as { strings?: unknown; values?: unknown };
    if (Array.isArray(maybeSql.strings) && Array.isArray(maybeSql.values)) {
      const strings = maybeSql.strings as readonly string[];
      const values = maybeSql.values as readonly unknown[];
      let out = '';
      strings.forEach((str, i) => {
        out += str;
        if (i < values.length) out += sqlTextOf(values[i]);
      });
      return out;
    }
  }
  return '';
}

function capturedSqlText(): string {
  let out = '';
  for (const call of $queryRaw.mock.calls) {
    const [strings, ...values] = call as unknown as [readonly string[], ...unknown[]];
    out += strings.join(' ') + ' ' + values.map(sqlTextOf).join(' ');
  }
  return out;
}

describe('adsRepository.findMany search tsquery fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // findMany's search branch issues two $queryRaw calls in Promise.all:
    // id page first, COUNT second. Empty id page short-circuits findMany.
    $queryRaw
      .mockResolvedValueOnce([]) // id rows
      .mockResolvedValueOnce([{ count: 0n }]); // count rows
  });

  it('uses plainto_tsquery (never raw to_tsquery) when the analyzer finds no concepts', async () => {
    // "!!!" sanitizes to zero tokens -> tsQueryString is null. On the old
    // code this exact input was embedded raw into to_tsquery, which makes
    // Postgres throw 42601 (500). plainto_tsquery cannot throw.
    const result = await adsRepository.findMany({ search: '!!!' });

    expect(result).toEqual({ ads: [], total: 0 });
    const sql = capturedSqlText();
    expect(sql).toContain('plainto_tsquery');
    expect(sql).not.toContain('@@ to_tsquery');
  });

  it('still uses the analyzer tsquery (to_tsquery) for normal searches', async () => {
    $queryRaw.mockReset();
    $queryRaw
      .mockResolvedValueOnce([]) // id rows
      .mockResolvedValueOnce([{ count: 0n }]); // count rows

    await adsRepository.findMany({ search: 'سيارة' });

    const sql = capturedSqlText();
    expect(sql).toContain('@@ to_tsquery');
    expect(sql).not.toContain('plainto_tsquery');
  });
});
