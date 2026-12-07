import fs from 'fs';
import path from 'path';

/**
 * Regression coverage for the Dec 2026 production hang: request-scoped
 * Redis clients had no commandTimeout, so a socket that accepted the
 * connection but never answered parked credentialed requests forever
 * while PING-based readiness stayed green.
 *
 * tests/setup.ts globally mocks src/config/redis with an in-memory fake
 * whose clients carry no ioredis options, so these assertions read the
 * module source structurally instead of touching live clients (same
 * approach as the BullMQ exclusion check).
 */
const source = fs.readFileSync(path.join(__dirname, '../../src/config/redis.ts'), 'utf8');

describe('redis client command timeouts (structural)', () => {
  it('defines a 5s request-scoped command timeout', () => {
    expect(source).toMatch(/const REQUEST_COMMAND_TIMEOUT_MS = 5_000;/);
  });

  it('applies the timeout to the primary (request-scoped) client', () => {
    const factory = source.slice(
      source.indexOf('function createPrimaryClient'),
      source.indexOf('function createServiceClient')
    );
    expect(factory).toContain('commandTimeout: REQUEST_COMMAND_TIMEOUT_MS');
  });

  it('applies the timeout to per-service clients (session/cache/rateLimit/buffer)', () => {
    const factory = source.slice(source.indexOf('function createServiceClient'));
    expect(factory).toContain('commandTimeout: REQUEST_COMMAND_TIMEOUT_MS');
  });

  it('does not let BullMQ inherit the request timeout (blocking calls)', () => {
    const factoryBody = source.slice(source.indexOf('export function createBullMqConnection'));
    expect(factoryBody).not.toContain('REQUEST_COMMAND_TIMEOUT_MS');
    expect(factoryBody).not.toContain('commandTimeout');
  });
});
