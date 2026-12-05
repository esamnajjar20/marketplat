import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import {
  addNotificationStreamClient,
  publishNotificationEvent,
  shutdownNotificationStream,
} from '../../src/shared/realtime/notificationStream';

jest.mock('../../src/config/redis', () => {
  const subscriber = {
    status: 'ready',
    on: jest.fn(),
    subscribe: jest.fn().mockResolvedValue(1),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
  };
  return {
    pubSubRedis: {
      duplicate: jest.fn(() => subscriber),
      publish: jest.fn().mockResolvedValue(1),
    },
    cacheRedis: {},
    // tests/setup.ts's afterEach imports this module and calls
    // redis.__clear?.() — the export must exist even though the stream
    // itself only uses pubSubRedis/cacheRedis.
    redis: {},
  };
});

jest.mock('../../src/shared/realtime/replayBuffer', () => ({
  appendReplayEvent: jest.fn().mockResolvedValue('1-0'),
  compareEventIds: jest.fn((a: string, b: string) => a.localeCompare(b)),
  parseEventId: jest.fn(() => true),
  readReplayEvents: jest.fn().mockResolvedValue({ gap: false, events: [] }),
}));

jest.mock('../../src/shared/observability/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('notificationStream backpressure', () => {
  it('bounds a slow client queue and emits one durable resync marker on overflow', async () => {
    const response = new EventEmitter() as EventEmitter & {
      destroyed: boolean;
      writableEnded: boolean;
      write: jest.Mock<boolean, [string]>;
    };
    response.destroyed = false;
    response.writableEnded = false;
    response.write = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);

    const cleanup = addNotificationStreamClient('user-slow', response as unknown as Response);
    try {
      expect(response.write).toHaveBeenCalledTimes(1); // connected frame fills the socket buffer.

      for (let index = 0; index < 101; index += 1) {
        await publishNotificationEvent(
          'user-slow',
          {
            type: 'notification',
            action: 'created',
            notificationId: `notification-${index}`,
          },
          { buffer: false }
        );
      }

      // No queued frames are written until Node reports that the socket drained.
      expect(response.write).toHaveBeenCalledTimes(1);
      response.emit('drain');

      const writtenFrames = response.write.mock.calls.map(([frame]) => String(frame));
      expect(writtenFrames).toHaveLength(2);
      expect(writtenFrames[1]).toContain('event: resync');
      expect(writtenFrames[1]).toContain('slow_consumer');
    } finally {
      cleanup();
      await shutdownNotificationStream();
    }
  });
});

describe('notificationStream per-user connection cap', () => {
  function fakeResponse() {
    const response = new EventEmitter() as EventEmitter & {
      destroyed: boolean;
      writableEnded: boolean;
      write: jest.Mock<boolean, [string]>;
      end: jest.Mock<void, []>;
    };
    response.destroyed = false;
    response.writableEnded = false;
    response.write = jest.fn().mockReturnValue(true);
    response.end = jest.fn(() => {
      response.writableEnded = true;
      response.emit('close');
    });
    return response;
  }

  it('closes the oldest stream once a user exceeds the cap and keeps the newest', () => {
    const responses = Array.from({ length: 21 }, () => fakeResponse());
    const cleanups = responses.map(response =>
      addNotificationStreamClient('user-many-tabs', response as unknown as Response)
    );
    try {
      expect(responses[0].end).toHaveBeenCalledTimes(1);
      for (const response of responses.slice(1)) expect(response.end).not.toHaveBeenCalled();
    } finally {
      for (const cleanup of cleanups) cleanup();
    }
  });
});
