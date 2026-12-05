import { UserActivityType } from '@prisma/client';
import { activityBuffer } from '../../src/modules/engagement/activity/activity.buffer';
import { redis } from '../../src/config/redis';
import { evalScript } from '../../src/shared/redis/evalScript';

jest.mock('../../src/shared/redis/evalScript', () => ({
  evalScript: jest.fn(),
  hasBufferedWork: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    userActivity: {
      create: jest.fn(),
      createMany: jest.fn(),
    },
  },
}));

describe('activityBuffer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The global redis test double has no hash commands; add the ones the
    // inflight-batch protocol uses.
    Object.assign(redis as any, {
      hgetall: jest.fn().mockResolvedValue({}),
      hdel: jest.fn().mockResolvedValue(1),
      hlen: jest.fn().mockResolvedValue(0),
      llen: jest.fn().mockResolvedValue(0),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const input = {
    userId: 'user-1',
    type: UserActivityType.AD_CREATED,
    title: 'تم نشر إعلان جديد',
    description: 'iPhone 13',
  };

  describe('push', () => {
    it('pushes a serialized entry onto the Redis list with a TTL, via a pipeline', async () => {
      const pipelineMock = {
        rpush: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      jest.spyOn(redis, 'pipeline').mockReturnValue(pipelineMock as any);

      await activityBuffer.push(input);

      expect(pipelineMock.rpush).toHaveBeenCalledWith(
        'activity_buffer:pending',
        expect.stringContaining(input.userId)
      );
      expect(pipelineMock.expire).toHaveBeenCalledWith('activity_buffer:pending', 24 * 60 * 60);
      expect(pipelineMock.exec).toHaveBeenCalled();
    });

    it('falls back to a direct Postgres write when Redis is unavailable', async () => {
      jest.spyOn(redis, 'pipeline').mockImplementation(() => {
        throw new Error('redis down');
      });
      const prisma = await import('../../src/config/prisma');
      const create = jest.spyOn(prisma.prisma.userActivity, 'create').mockResolvedValue({} as any);

      await activityBuffer.push(input);

      expect(create).toHaveBeenCalledWith({
        data: { ...input, idempotencyKey: expect.any(String) },
      });
    });
  });

  describe('flush', () => {
    // flush() now stages a batch atomically via a Lua script (evalScript),
    // persists it with createMany(skipDuplicates) and acks it with HDEL.
    const stage = (entries: string[]) =>
      (evalScript as jest.Mock).mockResolvedValue(JSON.stringify(entries));

    beforeEach(() => {});

    it('stages entries via the Lua script and inserts them with one createMany() call', async () => {
      const entry = { ...input, idempotencyKey: 'idem-1', createdAt: '2026-08-08T00:00:00.000Z' };
      stage([JSON.stringify(entry)]);
      const prisma = await import('../../src/config/prisma');
      const createMany = jest
        .spyOn(prisma.prisma.userActivity, 'createMany')
        .mockResolvedValue({ count: 1 });

      await activityBuffer.flush();

      expect(evalScript).toHaveBeenCalledWith(
        redis,
        expect.any(String),
        2,
        'activity_buffer:pending',
        'activity_buffer:inflight',
        expect.any(String),
        '500'
      );
      expect(createMany).toHaveBeenCalledWith({
        data: [
          {
            userId: input.userId,
            type: input.type,
            title: input.title,
            description: input.description,
            idempotencyKey: 'idem-1',
            createdAt: new Date(entry.createdAt),
          },
        ],
        skipDuplicates: true,
      });
      expect(redis.hdel).toHaveBeenCalledWith('activity_buffer:inflight', expect.any(String));
    });

    it('does not overlap drains while a previous stage is pending', async () => {
      let resolveStage!: (value: string) => void;
      (evalScript as jest.Mock).mockReturnValue(
        new Promise<string>(resolve => {
          resolveStage = resolve;
        })
      );

      const first = activityBuffer.flush();
      const second = activityBuffer.flush();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(evalScript).toHaveBeenCalledTimes(1);

      resolveStage('[]');
      await Promise.all([first, second]);
    });

    it('keeps the staged batch in the inflight hash when the insert fails', async () => {
      const entry = { ...input, idempotencyKey: 'idem-1', createdAt: '2026-08-08T00:00:00.000Z' };
      stage([JSON.stringify(entry)]);
      const prisma = await import('../../src/config/prisma');
      jest.spyOn(prisma.prisma.userActivity, 'createMany').mockRejectedValue(new Error('db down'));

      await expect(activityBuffer.flush()).resolves.toBeUndefined();

      expect(redis.hdel).not.toHaveBeenCalled();
    });

    it('does nothing when the buffer is empty', async () => {
      stage([]);
      const prisma = await import('../../src/config/prisma');
      const createMany = jest.spyOn(prisma.prisma.userActivity, 'createMany');

      await activityBuffer.flush();

      expect(createMany).not.toHaveBeenCalled();
    });

    it('skips unparseable or incomplete entries instead of throwing', async () => {
      stage([
        'not-json',
        JSON.stringify({
          ...input,
          idempotencyKey: 'idem-2',
          createdAt: '2026-08-08T00:00:00.000Z',
        }),
      ]);
      const prisma = await import('../../src/config/prisma');
      const createMany = jest
        .spyOn(prisma.prisma.userActivity, 'createMany')
        .mockResolvedValue({ count: 1 });

      await expect(activityBuffer.flush()).resolves.not.toThrow();
      expect(createMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: [expect.objectContaining({ userId: input.userId })] })
      );
    });
  });

  describe('startFlushTimer', () => {
    it('starts the timer once even if called twice', () => {
      const setIntervalSpy = jest.spyOn(global, 'setInterval');
      activityBuffer.startFlushTimer();
      activityBuffer.startFlushTimer();
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      jest.spyOn(redis, 'llen').mockResolvedValue(0);
      return activityBuffer.stopFlushTimer();
    });
  });
});
