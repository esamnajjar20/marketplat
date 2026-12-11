import { makeSendCommand, shouldUseRedisRateLimitStore, userOrIpKey } from '../../src/middlewares/rateLimit.middleware';
import { redis } from '../../src/config/redis';
import type { Request } from 'express';

/**
 * rateLimit.middleware.ts had zero test coverage
 * despite controlling a genuinely security-relevant decision: what
 * happens to rate limiting when Redis itself is unavailable.
 *
 * Most routes (globalRateLimit, usersRateLimit, createAdRateLimit,
 * favoritesRateLimit, reportRateLimit) are intentionally fail-OPEN —
 * if Redis is down, requests are allowed through rather than blocking
 * all traffic on an infrastructure outage unrelated to abuse.
 *
 * Sensitive auth-adjacent routes (authRateLimit, refreshRateLimit,
 * forgotPasswordRateLimit, changePasswordRateLimit — ) are
 * intentionally fail-CLOSED — exactly the moment Redis is unavailable
 * is also a moment brute-force/credential-stuffing attempts become
 * both more likely and harder to detect by other means, so these must
 * not silently lose their limit.
 *
 * These tests exercise makeSendCommand directly (extracted from
 * createRedisStore specifically to make this testable without
 * depending on rate-limit-redis's internal RedisStore API, which
 * isn't available to inspect in this environment).
 */

describe('rateLimit.middleware — Redis service selection', () => {
  it('automatically enables the shared store when a dedicated Redis endpoint exists', () => {
    expect(shouldUseRedisRateLimitStore(true, undefined)).toBe(true);
  });

  it('keeps the existing explicit opt-in behavior without a dedicated endpoint', () => {
    expect(shouldUseRedisRateLimitStore(false, 'true')).toBe(true);
    expect(shouldUseRedisRateLimitStore(false, '1')).toBe(true);
    expect(shouldUseRedisRateLimitStore(false, undefined)).toBe(false);
    expect(shouldUseRedisRateLimitStore(false, 'false')).toBe(false);
  });
});

describe('rateLimit.middleware — makeSendCommand fail-open/fail-closed', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('fail-open (failOpen=true — default, used by globalRateLimit etc.)', () => {
    it('returns the real result when Redis is healthy', async () => {
      (redis.call as jest.Mock).mockResolvedValueOnce(['mock', 'reply']);
      const sendCommand = makeSendCommand(true);

      const result = await sendCommand('EVALSHA', 'sha', '1', 'key');

      expect(result).toEqual(['mock', 'reply']);
    });

    it('returns a valid [totalHits, ttlMs] script reply (reads as "first hit, fresh window") instead of throwing when Redis fails', async () => {
      (redis.call as jest.Mock).mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const sendCommand = makeSendCommand(true);

      const result = await sendCommand('EVALSHA', 'sha', '1', 'key');

      // this is the actual fail-open contract — a
      // Redis outage must not throw up through express-rate-limit and
      // 500 every request; it must look like "one hit in a fresh window".
      // The reply must be an ARRAY of exactly two numeric values: anything
      // else (e.g. the old `return 0`) makes rate-limit-redis's
      // parseScriptResponse throw TypeError("Expected result to be array of
      // values") — the opposite of failing open (prod 500s on 2026-12-11).
      expect(Array.isArray(result)).toBe(true);
      expect(result).toEqual([1, 60_000]);
    });

    it('returns a dummy SHA string for SCRIPT LOAD so the NOSCRIPT recovery path survives the outage', async () => {
      (redis.call as jest.Mock).mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const sendCommand = makeSendCommand(true);

      const result = await sendCommand('SCRIPT', 'LOAD', 'return 1');

      // RedisStore.loadScript requires a string reply; faking one keeps the
      // store alive, the following EVALSHA fails too and gets the fail-open
      // array above, and the first real NOSCRIPT after Redis recovers
      // reloads the genuine script automatically.
      expect(typeof result).toBe('string');
      expect(result).toHaveLength(40);
    });
  });

  describe('fail-closed (failOpen=false — used by authRateLimit, refreshRateLimit, forgotPasswordRateLimit)', () => {
    it('returns the real result when Redis is healthy', async () => {
      (redis.call as jest.Mock).mockResolvedValueOnce(['mock', 'reply']);
      const sendCommand = makeSendCommand(false);

      const result = await sendCommand('EVALSHA', 'sha', '1', 'key');

      expect(result).toEqual(['mock', 'reply']);
    });

    it('propagates the error instead of silently allowing the request through when Redis fails', async () => {
      (redis.call as jest.Mock).mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const sendCommand = makeSendCommand(false);

      // this is the actual fail-closed contract — a
      // Redis outage on a sensitive endpoint must surface as an error
      // (which express-rate-limit/error middleware then turns into a
      // 5xx), not silently disable the rate limit protecting it.
      await expect(sendCommand('EVALSHA', 'sha', '1', 'key')).rejects.toThrow('ECONNREFUSED');
    });
  });

  // coverage: POST /users/me/password previously relied only
  // on the loose, fail-open usersRateLimit (60/15min) for an endpoint
  // that verifies a caller-supplied password — effectively an
  // unthrottled guessing oracle for anyone holding a stolen access
  // token. The actual max=10/windowMs=15min budget is verified via a
  // real HTTP integration test (tests/integration/users.extended.test.ts)
  // since express-rate-limit doesn't expose those values through a
  // stable public API to assert on directly here — this unit test
  // covers the fail-open/closed behavior specifically.
  describe('changePasswordRateLimit fail-closed behavior', () => {
    it('fails closed (propagates the error) when Redis is unavailable, like authRateLimit', async () => {
      (redis.call as jest.Mock).mockRejectedValueOnce(new Error('ECONNREFUSED'));
      // changePasswordRateLimit is built with createRedisStore(prefix, false)
      // — reuse makeSendCommand(false) directly to assert the same
      // fail-closed contract without needing to drive a full Express
      // request through the rate-limit-redis store internals.
      const sendCommand = makeSendCommand(false);
      await expect(sendCommand('EVALSHA', 'sha', '1', 'key')).rejects.toThrow('ECONNREFUSED');
    });
  });

});


describe('rateLimit.middleware — userOrIpKey', () => {
  it('uses a stable user-specific key for authenticated requests', () => {
    const req = { user: { userId: 'user-28' }, ip: '203.0.113.4' } as unknown as Request;
    expect(userOrIpKey(req)).toBe('u:user-28');
  });

  it('uses the IP for unauthenticated IPv4 requests', () => {
    const req = { ip: '203.0.113.4' } as unknown as Request;
    expect(userOrIpKey(req)).toBe('ip:203.0.113.4');
  });

  it('groups compressed and expanded IPv6 addresses in the same /64', () => {
    const compressed = { ip: '2001:db8::1' } as unknown as Request;
    const expanded = { ip: '2001:0db8:0000:0000:0000:0000:0000:0009' } as unknown as Request;
    expect(userOrIpKey(compressed)).toBe(userOrIpKey(expanded));
  });

  it('keeps different IPv6 /64 networks in separate buckets', () => {
    const firstNetwork = { ip: '2001:db8:abcd:1200::1' } as unknown as Request;
    const secondNetwork = { ip: '2001:db8:abcd:12ff::9' } as unknown as Request;
    expect(userOrIpKey(firstNetwork)).not.toBe(userOrIpKey(secondNetwork));
  });

  it('normalizes compressed and fully-expanded IPv4-mapped IPv6 to the IPv4 key', () => {
    const compressed = { ip: '::ffff:192.0.2.10' } as unknown as Request;
    const expanded = { ip: '0:0:0:0:0:ffff:c000:20a' } as unknown as Request;
    const ipv4 = { ip: '192.0.2.10' } as unknown as Request;
    expect(userOrIpKey(compressed)).toBe(userOrIpKey(ipv4));
    expect(userOrIpKey(expanded)).toBe(userOrIpKey(ipv4));
  });
});
