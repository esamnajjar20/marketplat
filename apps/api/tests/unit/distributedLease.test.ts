import type Redis from 'ioredis';
import { withDistributedLease } from '../../src/shared/jobs/distributedLease';

describe('withDistributedLease', () => {
  const makeRedis = (setResult: string | null = 'OK') => {
    const redis = {
      set: jest.fn().mockResolvedValue(setResult),
      eval: jest.fn().mockResolvedValue(1),
    };
    return redis as unknown as Redis & { set: jest.Mock; eval: jest.Mock };
  };

  it('runs the task and releases only its own lease', async () => {
    const redis = makeRedis();
    const task = jest.fn().mockResolvedValue('done');

    const result = await withDistributedLease(redis, 'lease:test', task);

    expect(result).toEqual({ acquired: true, value: 'done' });
    expect(task).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      'lease:test',
      expect.any(String),
      'PX',
      15_000,
      'NX'
    );
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('DEL'"),
      1,
      'lease:test',
      expect.any(String)
    );
  });

  it('retains the lease until its TTL expires for periodic scheduler cooldowns', async () => {
    const redis = makeRedis();
    const task = jest.fn().mockResolvedValue('done');

    const result = await withDistributedLease(redis, 'lease:test', task, {
      ttlMs: 15_000,
      renewEveryMs: 5_000,
      retainLeaseUntilExpiry: true,
    });

    expect(result).toEqual({ acquired: true, value: 'done' });
    expect(task).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      'lease:test',
      expect.any(String),
      'PX',
      15_000,
      'NX'
    );
    // Reapply only the remaining TTL; do not delete the lease on completion.
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('PEXPIRE'"),
      1,
      'lease:test',
      expect.any(String),
      expect.any(String)
    );

    // A second PM2 process attempting the same tick sees the retained key
    // and must not call Go or fall back to an Express flush.
    redis.set.mockResolvedValueOnce(null);
    const duplicateTask = jest.fn();
    const duplicate = await withDistributedLease(
      redis,
      'lease:test',
      duplicateTask,
      { ttlMs: 15_000, retainLeaseUntilExpiry: true }
    );
    expect(duplicate).toEqual({ acquired: false });
    expect(duplicateTask).not.toHaveBeenCalled();
  });

  it('retains the cooldown after a failed periodic task to avoid a retry storm', async () => {
    const redis = makeRedis();
    const task = jest.fn().mockRejectedValue(new Error('task failed'));

    await expect(
      withDistributedLease(redis, 'lease:test', task, {
        ttlMs: 15_000,
        retainLeaseUntilExpiry: true,
      })
    ).rejects.toThrow('task failed');
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('PEXPIRE'"),
      1,
      'lease:test',
      expect.any(String),
      expect.any(String)
    );
  });

  it('does not run the task when another process owns the lease', async () => {
    const redis = makeRedis(null);
    const task = jest.fn();

    const result = await withDistributedLease(redis, 'lease:test', task);

    expect(result).toEqual({ acquired: false });
    expect(task).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('releases the lease when the task fails', async () => {
    const redis = makeRedis();
    const task = jest.fn().mockRejectedValue(new Error('task failed'));

    await expect(withDistributedLease(redis, 'lease:test', task)).rejects.toThrow('task failed');
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });
});
