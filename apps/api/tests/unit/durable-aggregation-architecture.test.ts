import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('durable aggregate queue migration', () => {
  const migration = readFileSync(
    join(
      __dirname,
      '../../prisma/migrations/20261130230000_add_durable_aggregate_queue/migration.sql'
    ),
    'utf8'
  );

  it('enqueues aggregate work inside source-table triggers and seeds existing entities', () => {
    expect(migration).toContain('CREATE TABLE "aggregation_dirty_entities"');
    expect(migration).toContain('marketplat_mark_aggregate_dirty');
    expect(migration).toContain('seller_ratings_queue_aggregate');
    expect(migration).toContain('seller_profiles_queue_ratings_on_suspension');
    expect(migration).toContain('seller_profiles_queue_ratings_on_identity_change');
    expect(migration).toContain('service_requests_queue_provider_aggregate_update');
    expect(migration).toContain('ads_queue_seller_counts_update');
    expect(migration).toContain('sale_records_queue_store_stats_update');
    expect(migration).toContain("SELECT 'SERVICE_PROVIDER'");
    expect(migration).toContain("SELECT 'STORE_SALES'");
  });
});
