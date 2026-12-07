import { __resetMonitoringStateForTests as reset, getMonitoringHistory as hist, recordRequestObservation as rec, getMonitoringEvents as ev } from '../../src/shared/observability/monitoringState';

const obs = (o: any = {}) => rec({ requestId: 'r', method: 'GET', route: '/x', statusCode: 200, durationMs: 10, ...o });

describe('minute-bucket sampling', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-01-01T10:00:10Z')); reset(); });
  afterEach(() => jest.useRealTimers());

  it('records no sample until the first request of the next minute arrives', () => {
    obs(); obs();
    expect(hist().samples).toHaveLength(0);
  });
  it('finalises the previous minute with counts, error split and average duration', () => {
    obs({ durationMs: 100 });
    obs({ statusCode: 404, durationMs: 200 });
    obs({ statusCode: 503, durationMs: 300 });
    jest.setSystemTime(new Date('2026-01-01T10:01:05Z'));
    obs();
    const [s] = hist().samples;
    expect(s).toMatchObject({ timestamp: '2026-01-01T10:00:00.000Z', requests: 3, errors: 2, serverErrors: 1, averageDurationMs: 200 });
    expect(s.rssBytes).toBeGreaterThan(0); expect(s.heapUsedBytes).toBeGreaterThan(0);
  });
  it('resets counters after rollover so the next sample only counts its own minute', () => {
    obs({ statusCode: 500 });
    jest.setSystemTime(new Date('2026-01-01T10:01:05Z')); obs();
    jest.setSystemTime(new Date('2026-01-01T10:02:05Z')); obs();
    const samples = hist().samples; // oldest first
    expect(samples).toHaveLength(2);
    expect(samples[0]).toMatchObject({ requests: 1, serverErrors: 1 });
    expect(samples[1]).toMatchObject({ requests: 1, errors: 0, serverErrors: 0 });
  });
  it('history honours the limit and returns oldest-first', () => {
    for (let i = 0; i < 4; i++) { jest.setSystemTime(new Date(`2026-01-01T10:0${i}:05Z`)); obs(); }
    jest.setSystemTime(new Date('2026-01-01T10:05:05Z')); obs();
    expect(hist().samples).toHaveLength(4);
    const two = hist(2).samples;
    expect(two.map(s => s.timestamp)).toEqual(['2026-01-01T10:02:00.000Z', '2026-01-01T10:03:00.000Z']);
    expect(hist(0.5).samples).toHaveLength(4);
    expect(hist().retentionMinutes).toBe(1440);
  });
  it('caps retained samples at 1440', () => {
    const t0 = new Date('2026-01-01T00:00:05Z').getTime();
    for (let i = 0; i <= 1445; i++) { jest.setSystemTime(t0 + i * 60_000); obs(); }
    expect(hist(5000).samples.length).toBe(1440);
  });
  it('caps stored events at 500, newest first', () => {
    for (let i = 0; i < 510; i++) obs({ statusCode: 500, requestId: `q${i}` });
    expect(ev(1000)).toHaveLength(200);
    expect(ev(200)[0].requestId).toBe('q509');
  });
  it('normalises odd inputs: invalid status, NaN duration, bad method and route', () => {
    obs({ statusCode: 1000 as any, durationMs: NaN, method: 'bad method!', route: 'no-slash?x=1' });
    const e = ev()[0];
    expect(e).toMatchObject({ statusCode: 500, durationMs: 0, method: 'OTHER', route: '/unknown' });
  });
});
