/**
 * notificationQueue + notificationJobs unit coverage (coverage batch 6).
 */
import {
  enqueuePush,
  deferPush,
  scheduleEmailFallback,
  startNotificationWorker,
  stopNotificationQueue,
} from '../../src/shared/queue/notificationQueue';
import {
  deferredPushJobId,
  emailFallbackJobId,
} from '../../src/shared/queue/notificationJobs';
import {
  processFanout,
  processWeb,
  processFcm,
  processEmailFallback,
} from '../../src/shared/queue/notificationProcessors';
import { recordFailedTask } from '../../src/shared/jobs/failedBackgroundTasks';

const queueAdd = jest.fn().mockResolvedValue({ id: 'j1' });
const queueGetJob = jest.fn();
const workerHandlers: Record<string, (...args: never[]) => void> = {};
let workerDispatch: (job: { name: string }) => Promise<void>;
const workerClose = jest.fn().mockResolvedValue(undefined);
const queueClose = jest.fn().mockResolvedValue(undefined);
const connQuit = jest.fn().mockResolvedValue('OK');

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: queueAdd,
    getJob: queueGetJob,
    on: jest.fn(),
    close: queueClose,
  })),
  Worker: jest.fn().mockImplementation((_name: string, dispatch: never) => {
    workerDispatch = dispatch;
    return {
      on: (event: string, handler: never) => {
        workerHandlers[event] = handler;
      },
      close: workerClose,
    };
  }),
}));
jest.mock('../../src/config/redis', () => ({
  createBullMqConnection: jest.fn().mockImplementation(() => ({ quit: () => connQuit() })),
}));
jest.mock('../../src/config/env', () => ({
  env: {
    notificationQueue: {
      enabled: true,
      workerEnabled: true,
      concurrency: 4,
      emailFallbackDelayMinutes: 30,
    },
  },
}));
jest.mock('../../src/shared/queue/notificationProcessors', () => ({
  processFanout: jest.fn().mockResolvedValue(undefined),
  processWeb: jest.fn().mockResolvedValue(undefined),
  processFcm: jest.fn().mockResolvedValue(undefined),
  processEmailFallback: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/jobs/failedBackgroundTasks', () => ({
  recordFailedTask: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const payload = { title: 't', body: 'b' } as never;

describe('job id helpers', () => {
  it('deferredPushJobId collapses per (user, tag) and stays undefined without a tag', () => {
    const a = deferredPushJobId('u1', 'chat:1');
    expect(a).toMatch(/^defer_u1_[0-9a-f]{16}$/);
    expect(deferredPushJobId('u1', 'chat:1')).toBe(a);
    expect(deferredPushJobId('u1', 'chat:2')).not.toBe(a);
    expect(deferredPushJobId('u1')).toBeUndefined();
  });

  it('emailFallbackJobId keys one pending check per user per deferral count', () => {
    expect(emailFallbackJobId('u1')).toBe('emailfb_u1_0');
    expect(emailFallbackJobId('u1', 2)).toBe('emailfb_u1_2');
  });
});

describe('producers', () => {
  afterEach(async () => {
    jest.clearAllMocks();
    await stopNotificationQueue();
  });

  it('enqueuePush adds a fanout job', async () => {
    await enqueuePush('u1', payload);
    expect(queueAdd).toHaveBeenCalledWith('fanout', { userId: 'u1', payload });
  });

  it('deferPush without a tag adds a delayed job with no collapse id', async () => {
    await deferPush('u1', payload, 5 * 60_000);
    const [, data, opts] = queueAdd.mock.calls[0];
    expect(data).toEqual({ userId: 'u1', payload, deferred: true });
    expect(opts.delay).toBeGreaterThanOrEqual(300_000);
    expect(opts.delay).toBeLessThan(300_000 + 60_000);
    expect(opts.jobId).toBeUndefined();
  });

  it('deferPush replaces a removable stale job so the newest copy wins', async () => {
    const remove = jest.fn().mockResolvedValue(undefined);
    queueGetJob.mockResolvedValue({ getState: jest.fn().mockResolvedValue('waiting'), remove });
    await deferPush('u1', { title: 't', body: 'b', tag: 'chat:9' } as never, 60_000);
    expect(remove).toHaveBeenCalled();
    expect(queueAdd.mock.calls[0][2].jobId).toBe(deferredPushJobId('u1', 'chat:9'));
  });

  it('deferPush derives a fresh id when the stale job is active', async () => {
    queueGetJob.mockResolvedValue({ getState: jest.fn().mockResolvedValue('active') });
    await deferPush('u1', { title: 't', body: 'b', tag: 'chat:9' } as never, 60_000);
    const jobId = queueAdd.mock.calls[0][2].jobId as string;
    expect(jobId.startsWith(`${deferredPushJobId('u1', 'chat:9')}_`)).toBe(true);
  });

  it('scheduleEmailFallback uses the env delay and a per-user job id', async () => {
    await scheduleEmailFallback('u7');
    expect(queueAdd).toHaveBeenCalledWith(
      'email-fallback',
      { userId: 'u7', deferrals: 0 },
      expect.objectContaining({ delay: 30 * 60_000, jobId: 'emailfb_u7_0', attempts: 3 })
    );
  });
});

describe('worker', () => {
  afterEach(async () => {
    jest.clearAllMocks();
    await stopNotificationQueue();
  });

  it('routes each job kind to its processor and drops unknown jobs', async () => {
    startNotificationWorker();
    await workerDispatch({ name: 'fanout' });
    expect(processFanout).toHaveBeenCalled();
    await workerDispatch({ name: 'web' });
    expect(processWeb).toHaveBeenCalled();
    await workerDispatch({ name: 'fcm' });
    expect(processFcm).toHaveBeenCalled();
    await workerDispatch({ name: 'email-fallback' });
    expect(processEmailFallback).toHaveBeenCalled();
    await expect(workerDispatch({ name: 'mystery' })).resolves.toBeUndefined();
  });

  it('records a durable breadcrumb only after the final attempt', async () => {
    startNotificationWorker();
    const job = {
      id: 'j1',
      name: 'web',
      data: { userId: 'u1', subscriptionId: 'sub1', payload: { tag: 't' } },
      opts: { attempts: 5 },
      attemptsMade: 3,
    };
    workerHandlers.failed(job as never, new Error('fcm down') as never);
    expect(recordFailedTask).not.toHaveBeenCalled();

    workerHandlers.failed({ ...job, attemptsMade: 5 } as never, new Error('fcm down') as never);
    expect(recordFailedTask).toHaveBeenCalledWith(
      'NOTIFICATION_DELIVERY',
      expect.objectContaining({ job: 'web', userId: 'u1', subscriptionId: 'sub1', tag: 't' }),
      expect.any(Error)
    );
  });

  it('does not start twice and stopNotificationQueue closes everything', async () => {
    const { Worker } = jest.requireMock('bullmq') as { Worker: jest.Mock };
    startNotificationWorker();
    startNotificationWorker();
    expect(Worker).toHaveBeenCalledTimes(1);
    await enqueuePush('u1', payload); // create the producer queue so it is closed too
    await stopNotificationQueue();
    expect(workerClose).toHaveBeenCalled();
    expect(queueClose).toHaveBeenCalled();
  });
});
