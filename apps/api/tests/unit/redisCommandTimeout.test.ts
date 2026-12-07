import { redis, sessionRedis, rateLimitRedis, bufferRedis } from '../../src/config/redis';

/**
 * Regression coverage for the Dec 2026 production hang: request-scoped
 * Redis clients had no commandTimeout, so a socket that accepted the
 * connection but never answered parked credentialed requests forever
 * while PING-based readiness stayed green. The command timeout must stay
 * on the request-scoped clients (primary + per-service) and must NOT leak
 * into BullMQ connections (blocking calls legitimately wait longer).
 */
describe('redis client command timeouts', () => {
  it.each([
    ['primary', redis],
    ['session', sessionRedis],
    ['rateLimit', rateLimitRedis],
    ['buffer', bufferRedis],
  ])('%s client has a 5s command timeout', (_name, client) => {
    expect(client.options.commandTimeout).toBe(5_000);
  });

  it('BullMQ connection factory source does not inherit the request timeout', () => {
    // createBullMqConnection spreads only commonOptions (never the
    // request-scoped commandTimeout), so its blocking calls stay unbounded.
    // Asserted structurally here because constructing a BullMQ connection
    // would open a real socket in tests.
    const fs = require('fs');
    const path = require('path');
    const source = fs.readFileSync(path.join(__dirname, '../../src/config/redis.ts'), 'utf8');
    const factoryBody = source.slice(source.indexOf('export function createBullMqConnection'));
    expect(factoryBody).not.toContain('REQUEST_COMMAND_TIMEOUT_MS');
    expect(factoryBody).not.toContain('commandTimeout');
  });
});
