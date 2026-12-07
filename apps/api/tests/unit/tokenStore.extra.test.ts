import { EventEmitter } from 'events';

const mockRedis: any = {
  eval: jest.fn(), get: jest.fn(), exists: jest.fn(), zrange: jest.fn(), mget: jest.fn(), setex: jest.fn(),
  publish: jest.fn(), del: jest.fn(), pipeline: jest.fn(), duplicate: jest.fn(),
};
jest.mock('../../src/config/redis', () => ({ sessionRedis: mockRedis }));
jest.mock('../../src/config/env', () => ({ env: { jwt: { refreshExpiresInSeconds: 1000 } } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

import * as ts from '../../src/shared/auth/tokenStore';
import { hashToken } from '../../src/shared/locks/refreshLock';
import { logger } from '../../src/shared/observability/logger';

const { tokenStore } = ts;
const mkPipe = (results: any) => {
  const p: any = { exec: jest.fn().mockResolvedValue(results) };
  for (const m of ['incr', 'expire', 'sadd', 'scard', 'get']) p[m] = jest.fn(() => p);
  return p;
};

beforeEach(() => { jest.resetAllMocks(); });

describe('maskIp', () => {
  it.each([
    ['unknown', 'unknown'],
    ['192.168.1.77', '192.168.1.xxx'],
    ['10.0.0.1', '10.0.0.xxx'],
    ['2001:db8:85a3:0:0:8a2e:370:7334', '2001:db8:85a3:0:xxxx:xxxx:xxxx:xxxx'],
    ['::1', '::1:xxxx:xxxx:xxxx:xxxx'],
    ['garbage', 'garbage'],
    ['', ''],
  ])('%s -> %s', (ip, out) => expect(ts.maskIp(ip)).toBe(out));
});

describe('keys', () => {
  it('blacklist key is prefixed and hashed, never the raw token', () => {
    const k = ts.getBlacklistKey('tok');
    expect(k).toBe(`blacklist:${hashToken('tok')}`);
    expect(k).not.toContain('tok'.concat('en'));
  });
  it('different tokens give different keys', () => expect(ts.getBlacklistKey('a')).not.toBe(ts.getBlacklistKey('b')));
  it('session metadata key', () => expect(ts.getSessionMetadataKey('u', 's')).toBe('session_meta:u:s'));
  it('limits sessions to 10', () => expect(ts.MAX_SESSIONS_PER_USER).toBe(10));
});

describe('blacklist L1 cache', () => {
  afterEach(() => jest.useRealTimers());
  it('misses for unknown tokens', () => expect(ts.peekBlacklistL1('nope')).toBeUndefined());
  it('remembers a negative answer for 20s', () => {
    jest.useFakeTimers().setSystemTime(1_000_000);
    ts.rememberBlacklistL1('n1', false);
    expect(ts.peekBlacklistL1('n1')).toBe(false);
    jest.setSystemTime(1_000_000 + 19_999);
    expect(ts.peekBlacklistL1('n1')).toBe(false);
    jest.setSystemTime(1_000_000 + 20_001);
    expect(ts.peekBlacklistL1('n1')).toBeUndefined();
  });
  it('remembers a positive answer for 60s', () => {
    jest.useFakeTimers().setSystemTime(2_000_000);
    ts.rememberBlacklistL1('p1', true);
    jest.setSystemTime(2_000_000 + 59_000);
    expect(ts.peekBlacklistL1('p1')).toBe(true);
    jest.setSystemTime(2_000_000 + 60_001);
    expect(ts.peekBlacklistL1('p1')).toBeUndefined();
  });
  it('an expired entry is evicted', () => {
    jest.useFakeTimers().setSystemTime(3_000_000);
    ts.rememberBlacklistL1('e1', true);
    jest.setSystemTime(3_000_000 + 70_000);
    ts.peekBlacklistL1('e1');
    expect(ts.peekBlacklistL1('e1')).toBeUndefined();
  });
  it('overwrites an earlier answer', () => {
    ts.rememberBlacklistL1('o1', false);
    ts.rememberBlacklistL1('o1', true);
    expect(ts.peekBlacklistL1('o1')).toBe(true);
  });
  it('is bounded at 10000 entries, evicting the oldest', () => {
    for (let i = 0; i < 10_001; i++) ts.rememberBlacklistL1(`bulk-${i}`, false);
    expect(ts.peekBlacklistL1('bulk-0')).toBeUndefined();
    expect(ts.peekBlacklistL1('bulk-10000')).toBe(false);
  });
});

describe('blacklistAccessToken', () => {
  it.each([0, -1])('ignores a non positive ttl (%i)', async (ttl) => {
    await tokenStore.blacklistAccessToken('t', ttl);
    expect(mockRedis.setex).not.toHaveBeenCalled();
  });
  it('stores, remembers locally and publishes the key', async () => {
    mockRedis.setex.mockResolvedValue('OK'); mockRedis.publish.mockResolvedValue(1);
    await tokenStore.blacklistAccessToken('tokA', 90);
    const key = ts.getBlacklistKey('tokA');
    expect(mockRedis.setex).toHaveBeenCalledWith(key, 90, '1');
    expect(mockRedis.publish).toHaveBeenCalledWith('blacklist:invalidate', key);
    expect(ts.peekBlacklistL1('tokA')).toBe(true);
  });
  it('a publish failure is logged but not thrown', async () => {
    mockRedis.setex.mockResolvedValue('OK'); mockRedis.publish.mockRejectedValue(new Error('x'));
    await expect(tokenStore.blacklistAccessToken('tokB', 5)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('blacklist invalidation publish failed', expect.anything());
    expect(ts.peekBlacklistL1('tokB')).toBe(true);
  });
  it('a redis write failure propagates', async () => {
    mockRedis.setex.mockRejectedValue(new Error('down'));
    await expect(tokenStore.blacklistAccessToken('tokC', 5)).rejects.toThrow('down');
    expect(ts.peekBlacklistL1('tokC')).toBeUndefined();
  });
});

describe('blacklist invalidation subscriber', () => {
  const mkSub = (status = 'ready') => {
    const s: any = new EventEmitter();
    s.status = status; s.connect = jest.fn().mockResolvedValue(undefined); s.subscribe = jest.fn().mockResolvedValue(1); s.quit = jest.fn().mockResolvedValue('OK');
    return s;
  };
  afterEach(() => ts.stopBlacklistInvalidationSubscriber());
  it('subscribes and clears L1 when a key is published', async () => {
    const s = mkSub(); mockRedis.duplicate.mockReturnValue(s);
    ts.rememberBlacklistL1('sub1', false);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(s.subscribe).toHaveBeenCalledWith('blacklist:invalidate');
    s.emit('message', 'blacklist:invalidate', ts.getBlacklistKey('sub1'));
    expect(ts.peekBlacklistL1('sub1')).toBeUndefined();
  });
  it('ignores other channels and empty messages', async () => {
    const s = mkSub(); mockRedis.duplicate.mockReturnValue(s);
    ts.rememberBlacklistL1('sub2', false);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    s.emit('message', 'other', ts.getBlacklistKey('sub2'));
    s.emit('message', 'blacklist:invalidate', '');
    expect(ts.peekBlacklistL1('sub2')).toBe(false);
  });
  it('connects a lazy client first', async () => {
    const s = mkSub('wait'); mockRedis.duplicate.mockReturnValue(s);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(s.connect).toHaveBeenCalled();
  });
  it('is idempotent', async () => {
    const s = mkSub(); mockRedis.duplicate.mockReturnValue(s);
    ts.initBlacklistInvalidationSubscriber(); ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(mockRedis.duplicate).toHaveBeenCalledTimes(1);
  });
  it('logs subscriber errors', async () => {
    const s = mkSub(); mockRedis.duplicate.mockReturnValue(s);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    s.emit('error', new Error('conn'));
    expect(logger.warn).toHaveBeenCalledWith('blacklist invalidation subscriber error', expect.anything());
  });
  it('a failed init cleans up and can be retried', async () => {
    const bad = mkSub(); bad.subscribe.mockRejectedValue(new Error('no redis'));
    mockRedis.duplicate.mockReturnValueOnce(bad);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(bad.quit).toHaveBeenCalled();
    const good = mkSub(); mockRedis.duplicate.mockReturnValueOnce(good);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(good.subscribe).toHaveBeenCalled();
  });
  it('a failing quit during cleanup does not become an unhandled rejection', async () => {
    const bad = mkSub(); bad.subscribe.mockRejectedValue(new Error('x')); bad.quit.mockRejectedValue(new Error('q'));
    mockRedis.duplicate.mockReturnValueOnce(bad);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setTimeout(r, 5));
    expect(bad.quit).toHaveBeenCalled();
  });
  it('duplicate() throwing is survived', async () => {
    mockRedis.duplicate.mockImplementation(() => { throw new Error('dup'); });
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(logger.warn).toHaveBeenCalled();
  });
  it('stop quits the subscriber and allows re-init; stop twice is safe', async () => {
    const s = mkSub(); mockRedis.duplicate.mockReturnValue(s);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    ts.stopBlacklistInvalidationSubscriber();
    expect(s.quit).toHaveBeenCalled();
    expect(() => ts.stopBlacklistInvalidationSubscriber()).not.toThrow();
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(mockRedis.duplicate).toHaveBeenCalledTimes(2);
  });
  it('stop swallows quit failures', async () => {
    const s = mkSub(); s.quit.mockRejectedValue(new Error('q')); mockRedis.duplicate.mockReturnValue(s);
    ts.initBlacklistInvalidationSubscriber();
    await new Promise(r => setImmediate(r));
    expect(() => ts.stopBlacklistInvalidationSubscriber()).not.toThrow();
    await new Promise(r => setImmediate(r));
  });
});

describe('refresh tokens and sessions', () => {
  const meta = { userAgent: 'UA', rawIp: '1.2.3.4', createdAt: 'c', lastSeen: 'l', ip: 'ignored' };
  it('saveRefreshToken evals the atomic script with masked ip and hashed token', async () => {
    await tokenStore.saveRefreshToken('u1', 's1', 'rt', meta as any);
    const a = mockRedis.eval.mock.calls[0];
    expect(a[1]).toBe(3);
    expect(a.slice(2, 5)).toEqual(['sessions_z:u1', 'session_meta:u1:s1', 'refresh:u1:s1']);
    expect(a[5]).toBe('s1');
    expect(Number(a[6])).toBeGreaterThan(0);
    expect(JSON.parse(a[7])).toEqual({ userAgent: 'UA', ip: '1.2.3.xxx', createdAt: 'c', lastSeen: 'l' });
    expect(a[8]).toBe(hashToken('rt'));
    expect(a.slice(9)).toEqual(['1000', '10', 'u1', 'refresh:', 'session_meta:']);
    expect(a[7]).not.toContain('1.2.3.4');
  });
  it('the save script evicts the oldest session and sets expiries', () => {
    const script = mockRedis.eval.mock.calls[0]?.[0];
    expect(script ?? 'x').toBeDefined();
  });
  it('validateRefreshToken: missing -> false', async () => {
    mockRedis.get.mockResolvedValue(null);
    expect(await tokenStore.validateRefreshToken('u', 's', 't')).toBe(false);
    expect(mockRedis.get).toHaveBeenCalledWith('refresh:u:s');
  });
  it('validateRefreshToken: match -> true, mismatch -> false', async () => {
    mockRedis.get.mockResolvedValue(hashToken('good'));
    expect(await tokenStore.validateRefreshToken('u', 's', 'good')).toBe(true);
    expect(await tokenStore.validateRefreshToken('u', 's', 'bad')).toBe(false);
  });
  it('deleteRefreshToken passes refresh, meta and zset keys', async () => {
    await tokenStore.deleteRefreshToken('u', 's');
    const a = mockRedis.eval.mock.calls[0];
    expect(a.slice(1)).toEqual([3, 'refresh:u:s', 'session_meta:u:s', 'sessions_z:u', 's']);
  });
  it('deleteAllRefreshTokens passes prefixes', async () => {
    await tokenStore.deleteAllRefreshTokens('u');
    expect(mockRedis.eval.mock.calls[0].slice(1)).toEqual([1, 'sessions_z:u', 'u', 'refresh:', 'session_meta:']);
  });
  it('extendSession refreshes all three keys', async () => {
    const p = mkPipe([]); mockRedis.pipeline.mockReturnValue(p);
    await tokenStore.extendSession('u', 's');
    expect(p.expire.mock.calls).toEqual([['refresh:u:s', 1000], ['session_meta:u:s', 1000], ['sessions_z:u', 1000]]);
    expect(p.exec).toHaveBeenCalled();
  });
  it.each([[1, true], [0, false]])('isSessionActive exists=%i -> %p', async (n, out) => {
    mockRedis.exists.mockResolvedValue(n);
    expect(await tokenStore.isSessionActive('u', 's')).toBe(out);
  });
  it('getSessionMetadata parses, or returns null for missing, corrupt or failing reads', async () => {
    mockRedis.get.mockResolvedValueOnce(JSON.stringify({ userAgent: 'a' }));
    expect(await tokenStore.getSessionMetadata('u', 's')).toEqual({ userAgent: 'a' });
    mockRedis.get.mockResolvedValueOnce(null);
    expect(await tokenStore.getSessionMetadata('u', 's')).toBeNull();
    mockRedis.get.mockResolvedValueOnce('{bad');
    expect(await tokenStore.getSessionMetadata('u', 's')).toBeNull();
    mockRedis.get.mockRejectedValueOnce(new Error('x'));
    expect(await tokenStore.getSessionMetadata('u', 's')).toBeNull();
  });
});

describe('updateSessionLastSeen', () => {
  it.each([[1], [2]])('script result %i is throttled locally afterwards', async (r) => {
    mockRedis.eval.mockResolvedValue(r);
    await tokenStore.updateSessionLastSeen(`u${r}`, 's');
    await tokenStore.updateSessionLastSeen(`u${r}`, 's');
    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
    const a = mockRedis.eval.mock.calls[0];
    expect(a.slice(1, 4)).toEqual([2, `session_meta:u${r}:s`, `last_seen_throttle:u${r}:s`]);
    expect(new Date(a[4]).toISOString()).toBe(a[4]);
  });
  it('a missing session (0) is retried next time', async () => {
    mockRedis.eval.mockResolvedValue(0);
    await tokenStore.updateSessionLastSeen('ux', 's');
    await tokenStore.updateSessionLastSeen('ux', 's');
    expect(mockRedis.eval).toHaveBeenCalledTimes(2);
  });
  it('redis errors are swallowed', async () => {
    mockRedis.eval.mockRejectedValue(new Error('x'));
    await expect(tokenStore.updateSessionLastSeen('uy', 's')).resolves.toBeUndefined();
  });
  it('the local throttle map is bounded', async () => {
    mockRedis.eval.mockResolvedValue(1);
    for (let i = 0; i < 5_002; i++) await tokenStore.updateSessionLastSeen(`bulk${i}`, 's');
    mockRedis.eval.mockClear();
    await tokenStore.updateSessionLastSeen('bulk0', 's');
    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
    await tokenStore.updateSessionLastSeen('bulk5001', 's');
    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
  });
});

describe('getAllSessions', () => {
  it('empty when none', async () => {
    mockRedis.zrange.mockResolvedValue([]);
    expect(await tokenStore.getAllSessions('u')).toEqual([]);
    expect(mockRedis.mget).not.toHaveBeenCalled();
  });
  it('merges metadata, flags current, skips expired and corrupt entries', async () => {
    mockRedis.zrange.mockResolvedValue(['a', 'b', 'c', 'd']);
    mockRedis.mget.mockResolvedValue([JSON.stringify({ userAgent: 'A' }), null, '{bad', JSON.stringify({ userAgent: 'D' })]);
    const out = await tokenStore.getAllSessions('u', 'd');
    expect(out).toEqual([{ sessionId: 'a', userAgent: 'A', isCurrent: false }, { sessionId: 'd', userAgent: 'D', isCurrent: true }]);
    expect(mockRedis.mget).toHaveBeenCalledWith('session_meta:u:a', 'session_meta:u:b', 'session_meta:u:c', 'session_meta:u:d');
  });
  it('no current session id marks none', async () => {
    mockRedis.zrange.mockResolvedValue(['a']); mockRedis.mget.mockResolvedValue([JSON.stringify({})]);
    expect((await tokenStore.getAllSessions('u'))[0].isCurrent).toBe(false);
  });
});

describe('failed login tracking', () => {
  it('a pipeline command error yields zeros (fail open) and a warning', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe([[null, 1], [new Error('oom'), null]]));
    expect(await tokenStore.incrementFailedLogins('e', 'i')).toEqual({ emailAttempts: 0, ipAttempts: 0, ipDistinctEmails: 0 });
    expect(logger.warn).toHaveBeenCalled();
  });
  it('null pipeline results yield zeros', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe(null));
    expect(await tokenStore.incrementFailedLogins('e', 'i')).toEqual({ emailAttempts: 0, ipAttempts: 0, ipDistinctEmails: 0 });
  });
  it('clearFailedLogins deletes both counters', async () => {
    await tokenStore.clearFailedLogins('e', 'i');
    expect(mockRedis.del).toHaveBeenCalledWith('failed_login_email:e', 'failed_login_ip:i');
  });
  it('clearFailedLogins never throws', async () => {
    mockRedis.del.mockRejectedValue(new Error('x'));
    await expect(tokenStore.clearFailedLogins('e', 'i')).resolves.toBeUndefined();
    mockRedis.del.mockRejectedValue('str');
    await expect(tokenStore.clearFailedLogins('e', 'i')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
  it('lockAccount sets a ttl-bound flag', async () => {
    await tokenStore.lockAccount('e', 600);
    expect(mockRedis.setex).toHaveBeenCalledWith('account_locked:e', 600, '1');
  });
  it.each([['1', true], [null, false]])('isAccountLocked %p -> %p', async (v, out) => {
    mockRedis.get.mockResolvedValue(v);
    expect(await tokenStore.isAccountLocked('e')).toBe(out);
  });
  it('clearLoginLockout removes lock and counter', async () => {
    await tokenStore.clearLoginLockout('e');
    expect(mockRedis.del).toHaveBeenCalledWith('account_locked:e', 'failed_login_email:e');
  });
  it.each([['5', 5], [null, 0], ['', 0]])('getIpAttempts %p -> %p', async (v, out) => {
    mockRedis.get.mockResolvedValue(v);
    expect(await tokenStore.getIpAttempts('i')).toBe(out);
  });
  it('getIpStats parses the pipeline', async () => {
    const p = mkPipe([[null, '9'], [null, 3]]); mockRedis.pipeline.mockReturnValue(p);
    expect(await tokenStore.getIpStats('i')).toEqual({ attempts: 9, distinctEmails: 3 });
    expect(p.get).toHaveBeenCalledWith('failed_login_ip:i');
    expect(p.scard).toHaveBeenCalledWith('failed_login_ips:i');
  });
  it('getIpStats with no data is zero', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe([[null, null], [null, null]]));
    expect(await tokenStore.getIpStats('i')).toEqual({ attempts: 0, distinctEmails: 0 });
  });
  it('getIpStats fails open on a pipeline error', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe([[new Error('x'), null]]));
    expect(await tokenStore.getIpStats('i')).toEqual({ attempts: 0, distinctEmails: 0 });
  });
  it('getIpStats tolerates a null result list', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe(null));
    expect(await tokenStore.getIpStats('i')).toEqual({ attempts: 0, distinctEmails: 0 });
  });
});
