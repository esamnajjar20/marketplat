import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('sales stats cache architecture', () => {
  const publicStatsSource = readFileSync(
    join(__dirname, '../../src/modules/commerce/sales/public-stats.controller.ts'),
    'utf8'
  );

  it('reads the durable projection and retains a cold-start source-of-truth fallback', () => {
    expect(publicStatsSource).toContain('prisma.salesStatsCache.findUnique');
    expect(publicStatsSource).toContain('FROM "sale_records"');
    expect(publicStatsSource).toContain('cachedStats');
    expect(publicStatsSource).toContain('cacheIsFresh');
    expect(publicStatsSource).toContain('5 * 60 * 1000');
  });
});
