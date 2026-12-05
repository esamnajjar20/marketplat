import {
  unreadNotificationsCache,
  clearUnreadNotificationsCacheL1ForTests,
} from '../../src/shared/cache/unreadNotificationsCache';
import { cacheRedis as redis } from '../../src/config/redis';

jest.mock('../../src/config/redis', () => ({
  cacheRedis: {
    get: jest.fn(),
    eval: jest.fn(),
    publish: jest.fn(),
    duplicate: jest.fn(() => ({
      status: 'ready',
      on: jest.fn(),
      subscribe: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    })),
  },
}));

describe('unreadNotificationsCache', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearUnreadNotificationsCacheL1ForTests();
    (redis.get as jest.Mock).mockResolvedValue('0');
    (redis.eval as jest.Mock).mockResolvedValue(['0', false]);
    (redis.publish as jest.Mock).mockResolvedValue(0);
  });

  it('returns null on a Redis cache miss', async () => {
    expect(await unreadNotificationsCache.get('u1')).toBeNull();
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('local generation'),
      2,
      'unread_notifications_count:u1',
      'unread_notifications_count:generation:u1'
    );
  });

  it('parses a finite non-negative cached count', async () => {
    (redis.eval as jest.Mock).mockResolvedValueOnce(['3', '7']);
    expect(await unreadNotificationsCache.get('u1')).toBe(7);
    // Second read is served from the process L1 cache.
    expect(await unreadNotificationsCache.get('u1')).toBe(7);
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it.each(['abc', '-1', 'Infinity'])('rejects an invalid count %s', async value => {
    (redis.eval as jest.Mock).mockResolvedValueOnce(['0', value]);
    expect(await unreadNotificationsCache.get('u1')).toBeNull();
  });

  it('bypasses the cache when Redis throws', async () => {
    (redis.eval as jest.Mock).mockRejectedValueOnce(new Error('down'));
    expect(await unreadNotificationsCache.get('u1')).toBeNull();
  });

  it('does not return an in-flight cache read after local invalidation', async () => {
    let finishRead!: (value: [string, string | false]) => void;
    (redis.eval as jest.Mock).mockImplementation((script: string) => {
      // The invalidate script also contains "local generation = redis.call", so match it first.
      if (script.includes("redis.call('INCR'")) return Promise.resolve(9);
      if (script.includes('local generation = redis.call')) {
        return new Promise<[string, string | false]>(resolve => {
          finishRead = resolve;
        });
      }
      return Promise.resolve(0);
    });

    const pendingRead = unreadNotificationsCache.get('u1');
    await unreadNotificationsCache.invalidate('u1');
    finishRead(['8', '12']);
    await expect(pendingRead).resolves.toBeNull();
  });

  it('writes only when the supplied generation is still current', async () => {
    (redis.eval as jest.Mock).mockResolvedValueOnce(1);
    await unreadNotificationsCache.set('u1', 3, '4');
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('if generation ~= ARGV[1] then return 0 end'),
      2,
      'unread_notifications_count:u1',
      'unread_notifications_count:generation:u1',
      '4',
      expect.any(Number),
      '4:3'
    );
  });

  it('does not write a count whose generation was invalidated', async () => {
    (redis.eval as jest.Mock).mockResolvedValueOnce(0);
    await unreadNotificationsCache.set('u1', 3, '4');
    (redis.eval as jest.Mock).mockResolvedValueOnce(['5', false]);
    expect(await unreadNotificationsCache.get('u1')).toBeNull();
  });

  it('fences an in-flight L1 write that completes after local invalidation', async () => {
    let finishWrite!: (value: number) => void;
    (redis.eval as jest.Mock).mockImplementation((script: string) => {
      if (script.includes('if generation ~= ARGV[1]')) {
        return new Promise<number>(resolve => {
          finishWrite = resolve;
        });
      }
      if (script.includes("redis.call('INCR'")) return Promise.resolve(6);
      if (script.includes("local generation = redis.call('GET'"))
        return Promise.resolve(['6', false]);
      return Promise.resolve(0);
    });

    const pendingWrite = unreadNotificationsCache.set('u1', 3, '5');
    // Local epoch is bumped synchronously before the remote invalidation finishes.
    await unreadNotificationsCache.invalidate('u1');
    finishWrite(1);
    await pendingWrite;

    expect(await unreadNotificationsCache.get('u1')).toBeNull();
  });

  it('rejects a delayed count writer that starts after local invalidation', async () => {
    const requestEpoch = unreadNotificationsCache.getLocalGeneration('u1');
    await unreadNotificationsCache.invalidate('u1');
    (redis.eval as jest.Mock).mockClear();

    await expect(unreadNotificationsCache.set('u1', 12, '0', requestEpoch)).resolves.toBe(false);
    expect(redis.eval).not.toHaveBeenCalled();
    expect(await unreadNotificationsCache.get('u1')).toBeNull();
  });

  it('increments the shared generation, deletes the key, and publishes structured invalidation', async () => {
    (redis.eval as jest.Mock).mockResolvedValueOnce(8);
    await unreadNotificationsCache.invalidate('u1');
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('INCR'"),
      2,
      'unread_notifications_count:u1',
      'unread_notifications_count:generation:u1',
      expect.any(Number)
    );
    expect(redis.publish).toHaveBeenCalledWith(
      'unread_notifications_count:invalidate',
      JSON.stringify({ userId: 'u1' })
    );
  });

  it('keeps non-strict invalidation best-effort when Redis is unavailable', async () => {
    (redis.eval as jest.Mock).mockRejectedValueOnce(new Error('down'));
    (redis.publish as jest.Mock).mockRejectedValueOnce(new Error('down'));
    await expect(unreadNotificationsCache.invalidate('u1')).resolves.toBeUndefined();
  });
});
