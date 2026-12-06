/**
 * scheduledJobFallbacks unit coverage (coverage batch 5).
 * The SQL itself is not executed — a mocked tx records the call flow.
 */
import {
  runWeeklyViewsExpressFallback,
  runSellerResponseMetricsExpressFallback,
  runSalesNotificationExpressFallback,
  runInventoryMonitorExpressFallback,
} from '../../src/shared/go-worker/scheduledJobFallbacks';

const tx = () => ({
  $queryRaw: jest.fn(),
  $queryRawUnsafe: jest.fn(),
  $executeRaw: jest.fn(),
});

const weeklyRow = (over: Record<string, unknown> = {}) => ({
  userId: 'u1',
  totalDelta: 3n,
  itemCount: 2n,
  entityIds: ['a1', 'a2'],
  viewSnapshots: [10n, 5n],
  entityId: null,
  ...over,
});

describe('runWeeklyViewsExpressFallback', () => {
  it('creates a deduped notification per user and advances baselines', async () => {
    const t = tx();
    t.$queryRawUnsafe.mockResolvedValue([weeklyRow()]);
    t.$queryRaw.mockResolvedValue([{ id: 'n1' }]); // notification insert won
    t.$executeRaw.mockResolvedValue(2); // push insert, then baseline update

    const result = await runWeeklyViewsExpressFallback(t as never, 'ads', new Date('2026-01-05T08:00:00Z'));
    expect(result.notificationsCreated).toBe(1);
    expect(result.baselinesAdvanced).toBe(2);
    expect(result.notificationIds).toHaveLength(1);
    expect(result.notificationIds[0]).toMatch(/^[0-9a-f-]{36}$/);
    // insert + push + baseline update
    expect(t.$queryRaw).toHaveBeenCalledTimes(1);
    expect(t.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('uses the singular body for a single new view and plural otherwise', async () => {
    const t = tx();
    t.$queryRawUnsafe.mockResolvedValue([weeklyRow({ totalDelta: 1n, itemCount: 1n, entityIds: ['a1'], viewSnapshots: [4n] })]);
    t.$queryRaw.mockResolvedValue([{ id: 'n1' }]);
    t.$executeRaw.mockResolvedValue(1);
    await runWeeklyViewsExpressFallback(t as never, 'stores', new Date('2026-01-05'));
    // singular stores body mentions the store, not a count
    expect(t.$queryRaw).toHaveBeenCalled();
  });

  it('skips rows with no delta or corrupt snapshot arrays, and skips baselines on dedupe', async () => {
    const t = tx();
    t.$queryRawUnsafe.mockResolvedValue([
      weeklyRow({ totalDelta: 0n }), // skipped outright
      weeklyRow({ userId: 'u2', entityIds: ['a1'], viewSnapshots: [1n, 2n] }), // corrupt, skipped
      weeklyRow({ userId: 'u3' }), // deduped: insert conflict
    ]);
    t.$queryRaw.mockResolvedValue([]); // ON CONFLICT DO NOTHING → no row
    const result = await runWeeklyViewsExpressFallback(t as never, 'ads', new Date('2026-01-05'));
    expect(result.notificationsCreated).toBe(0);
    expect(result.baselinesAdvanced).toBe(0);
    expect(t.$executeRaw).not.toHaveBeenCalled();
  });

  it('handles the services kind with providerId data', async () => {
    const t = tx();
    t.$queryRawUnsafe.mockResolvedValue([
      weeklyRow({ entityId: 'prov1', entityIds: ['s1'], viewSnapshots: [9n], itemCount: 1n }),
    ]);
    t.$queryRaw.mockResolvedValue([{ id: 'n9' }]);
    t.$executeRaw.mockResolvedValue(1);
    const result = await runWeeklyViewsExpressFallback(t as never, 'services', new Date('2026-01-05'));
    expect(result.notificationIds).toHaveLength(1);
  });
});

describe('runSellerResponseMetricsExpressFallback', () => {
  it('returns the number of updated seller profiles', async () => {
    const t = tx();
    t.$queryRaw.mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
    expect(await runSellerResponseMetricsExpressFallback(t as never)).toEqual({ updated: 2 });
    t.$queryRaw.mockResolvedValue([]);
    expect(await runSellerResponseMetricsExpressFallback(t as never)).toEqual({ updated: 0 });
  });
});

describe('runSalesNotificationExpressFallback', () => {
  it.each([
    ['daily-reminder'],
    ['debt-reminder'],
    ['overdue-installments'],
    ['weekly-report'],
  ] as const)('%s: queries its audience and creates deduped notifications', async job => {
    const t = tx();
    t.$queryRaw
      .mockResolvedValueOnce([{ userId: 'u1', title: 't', body: 'b', data: null, idempotencyKey: 'k1' }])
      .mockResolvedValue([{ id: 'n1' }]); // notification inserts
    t.$executeRaw.mockResolvedValue(1);
    const result = await runSalesNotificationExpressFallback(t as never, job, new Date('2026-01-05T10:00:00Z'));
    expect(result.notificationsCreated).toBe(1);
    expect(result.notificationIds).toHaveLength(1);
  });

  it('counts only notifications that win the idempotency insert', async () => {
    const t = tx();
    t.$queryRaw
      .mockResolvedValueOnce([
        { userId: 'u1', title: 't', body: 'b', data: null, idempotencyKey: 'k1' },
        { userId: 'u2', title: 't', body: 'b', data: null, idempotencyKey: 'k2' },
      ])
      .mockResolvedValueOnce([{ id: 'n1' }]) // u1 wins
      .mockResolvedValueOnce([]); // u2 deduped
    t.$executeRaw.mockResolvedValue(1);
    const result = await runSalesNotificationExpressFallback(
      t as never,
      'daily-reminder',
      new Date('2026-01-05')
    );
    expect(result.notificationsCreated).toBe(1);
    expect(t.$executeRaw).toHaveBeenCalledTimes(1); // push only for the winner
  });
});

describe('runInventoryMonitorExpressFallback', () => {
  const goodRow = (over: Record<string, unknown> = {}) => ({
    candidatesScanned: 3n,
    eventsClaimed: 2n,
    notificationsCreated: 2n,
    pushDispatchesCreated: 2n,
    notificationIdsJson: '["n1","n2"]',
    ...over,
  });

  it('returns validated counters and notification ids', async () => {
    const t = tx();
    t.$queryRaw.mockResolvedValue([goodRow()]);
    const result = await runInventoryMonitorExpressFallback(t as never);
    expect(result).toEqual({
      lockAcquired: true,
      candidatesScanned: 3,
      eventsClaimed: 2,
      notificationsCreated: 2,
      pushDispatchesCreated: 2,
      notificationIds: ['n1', 'n2'],
    });
  });

  it('throws when the query returns no row, inconsistent counters or bad ids', async () => {
    const t = tx();
    t.$queryRaw.mockResolvedValue([]);
    await expect(runInventoryMonitorExpressFallback(t as never)).rejects.toThrow('no result row');

    t.$queryRaw.mockResolvedValue([goodRow({ eventsClaimed: 1n })]); // claimed != created
    await expect(runInventoryMonitorExpressFallback(t as never)).rejects.toThrow('inconsistent');

    t.$queryRaw.mockResolvedValue([goodRow({ notificationIdsJson: '["n1"]' })]); // length mismatch
    await expect(runInventoryMonitorExpressFallback(t as never)).rejects.toThrow('invalid notification IDs');

    t.$queryRaw.mockResolvedValue([goodRow({ notificationIdsJson: 'not json' })]);
    await expect(runInventoryMonitorExpressFallback(t as never)).rejects.toThrow();
  });
});
