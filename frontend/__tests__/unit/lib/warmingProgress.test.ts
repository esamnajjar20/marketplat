/**
 * __tests__/unit/lib/warmingProgress.test.ts
 */
import { describe, it, expect, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  broadcastProgress: vi.fn(),
  remote: { listener: null as null | ((source: string, update: object) => void) },
}));
const broadcastProgress = hoisted.broadcastProgress;
vi.mock('@/lib/warmingBroadcast', () => ({
  broadcastProgress: hoisted.broadcastProgress,
  subscribeRemoteProgress: vi.fn((cb: (s: string, u: object) => void) => {
    hoisted.remote.listener = cb;
  }),
}));

import {
  reportProgress,
  subscribeWarmingProgress,
  getWarmingProgressAggregate,
  type AggregatedProgress,
} from '@/lib/warmingProgress';

describe('warmingProgress aggregation', () => {
  it('starts idle with zeroed sources', () => {
    const agg = getWarmingProgressAggregate();
    expect(agg.active).toBe(false);
    expect(agg.completed).toBe(0);
    expect(agg.total).toBe(0);
  });

  it('aggregates only ACTIVE sources and flips active off when the last one idles', () => {
    const seen: AggregatedProgress[] = [];
    const unsub = subscribeWarmingProgress((p) => seen.push(p));

    // immediate snapshot on subscribe
    expect(seen.at(-1)!.active).toBe(false);

    reportProgress('core', { active: true, completed: 3, total: 10 });
    reportProgress('routes', { active: true, completed: 1, total: 2 });
    let agg = seen.at(-1)!;
    expect(agg).toMatchObject({ active: true, completed: 4, total: 12 });

    // idle an old source; its stale totals drop out of the aggregate
    reportProgress('core', { active: false });
    agg = seen.at(-1)!;
    expect(agg).toMatchObject({ active: true, completed: 1, total: 2 });
    // but its last reported state is still visible per-source
    expect(agg.bySource.core).toMatchObject({ active: false, completed: 3, total: 10 });

    reportProgress('routes', { active: false });
    expect(seen.at(-1)!.active).toBe(false);

    unsub();
  });

  it('merges partial updates instead of replacing the source state', () => {
    reportProgress('personal', { active: true, total: 5 });
    reportProgress('personal', { completed: 2 });
    const agg = getWarmingProgressAggregate();
    expect(agg.bySource.personal).toMatchObject({ active: true, completed: 2, total: 5 });
    reportProgress('personal', { active: false });
  });

  it('mirrors local reports to other tabs but applies remote updates without re-broadcasting', () => {
    broadcastProgress.mockClear();
    reportProgress('userdata', { active: true, completed: 1, total: 1 });
    expect(broadcastProgress).toHaveBeenCalledWith('userdata', { active: true, completed: 1, total: 1 });

    broadcastProgress.mockClear();
    expect(hoisted.remote.listener).not.toBeNull();
    hoisted.remote.listener!('userdata', { completed: 1 });
    // remote applied locally, NOT echoed back
    expect(broadcastProgress).not.toHaveBeenCalled();
    expect(getWarmingProgressAggregate().bySource.userdata.completed).toBe(1);
    reportProgress('userdata', { active: false });
  });

  it('unsubscribe stops notifications', () => {
    const seen: AggregatedProgress[] = [];
    const unsub = subscribeWarmingProgress((p) => seen.push(p));
    const afterSubscribe = seen.length;
    unsub();
    reportProgress('core', { active: true, completed: 0, total: 1 });
    expect(seen).toHaveLength(afterSubscribe);
    reportProgress('core', { active: false });
  });
});
