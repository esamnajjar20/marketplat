jest.mock('../../src/scripts/childJobRunner', () => ({
  getProductionScheduledJobScript: (name: string) => (name === 'daily-digest' ? 'digestScript' : null),
}));

import {
  parseDurableNotificationsRequest,
  parseOutboxNotificationsRequest,
  parsePushTargetRequest,
  parseScheduledJobRequest,
} from '../../src/modules/platform/internal-go-worker/internal-go-worker.validation';

const errOf = (r: any) => (r.ok ? null : r.error);

describe('parseScheduledJobRequest', () => {
  const ok = { jobName: 'daily-digest', scheduledFor: '2026-03-15' };
  it('accepts a known job and a real date', () => {
    expect(parseScheduledJobRequest(ok)).toEqual({ ok: true, value: ok });
  });
  it.each([
    ['null', null],
    ['array', []],
    ['string', 'x'],
    ['number', 5],
    ['undefined', undefined],
    ['extra key', { ...ok, extra: 1 }],
    ['unknown job', { ...ok, jobName: 'rm-rf' }],
    ['prototype key as job', { ...ok, jobName: 'constructor' }],
    ['non-string job', { ...ok, jobName: 5 }],
    ['missing job', { scheduledFor: '2026-03-15' }],
    ['missing date', { jobName: 'daily-digest' }],
    ['non-string date', { ...ok, scheduledFor: 20260315 }],
    ['slash date', { ...ok, scheduledFor: '2026/03/15' }],
    ['datetime', { ...ok, scheduledFor: '2026-03-15T00:00:00Z' }],
    ['short year', { ...ok, scheduledFor: '26-03-15' }],
    ['month 13', { ...ok, scheduledFor: '2026-13-01' }],
    ['day 32', { ...ok, scheduledFor: '2026-01-32' }],
    ['feb 30 rolls over', { ...ok, scheduledFor: '2026-02-30' }],
    ['feb 29 non-leap', { ...ok, scheduledFor: '2026-02-29' }],
    ['day zero', { ...ok, scheduledFor: '2026-03-00' }],
  ])('rejects %s with the historic message', (_n, body) => {
    expect(errOf(parseScheduledJobRequest(body))).toBe('invalid scheduled job request');
  });
  it('accepts a leap day', () => {
    expect(parseScheduledJobRequest({ ...ok, scheduledFor: '2028-02-29' }).ok).toBe(true);
  });
});

describe('parseOutboxNotificationsRequest', () => {
  const item = { id: 'n1', userId: 'u1', type: 'ad.sold', title: 'T', body: 'B', data: { a: 1 } };
  const ok = { eventId: 'ev1', notifications: [item] };
  it('accepts a valid callback and keeps the data', () => {
    expect(parseOutboxNotificationsRequest(ok)).toEqual({ ok: true, value: ok });
  });
  it('normalizes missing data to null', () => {
    const { data, ...rest } = item;
    const r: any = parseOutboxNotificationsRequest({ eventId: 'e', notifications: [rest] });
    expect(r.value.notifications[0].data).toBeNull();
  });
  it('keeps null data as null', () => {
    const r: any = parseOutboxNotificationsRequest({ eventId: 'e', notifications: [{ ...item, data: null }] });
    expect(r.value.notifications[0].data).toBeNull();
  });
  it('accepts empty title and body strings', () => {
    expect(parseOutboxNotificationsRequest({ eventId: 'e', notifications: [{ ...item, title: '', body: '' }] }).ok).toBe(true);
  });
  it('accepts exactly 50 notifications', () => {
    const list = Array.from({ length: 50 }, (_, i) => ({ ...item, id: `n${i}` }));
    expect(parseOutboxNotificationsRequest({ eventId: 'e', notifications: list }).ok).toBe(true);
  });
  it.each([
    ['null body', null],
    ['array body', []],
    ['extra top key', { ...ok, x: 1 }],
    ['missing eventId', { notifications: [item] }],
    ['empty eventId', { ...ok, eventId: '' }],
    ['long eventId', { ...ok, eventId: 'e'.repeat(129) }],
    ['numeric eventId', { ...ok, eventId: 1 }],
    ['notifications not array', { ...ok, notifications: {} }],
    ['no notifications', { ...ok, notifications: [] }],
    ['51 notifications', { ...ok, notifications: Array.from({ length: 51 }, (_, i) => ({ ...item, id: `n${i}` })) }],
  ])('rejects the callback: %s', (_n, body) => {
    expect(errOf(parseOutboxNotificationsRequest(body))).toBe('invalid outbox notification callback');
  });
  it.each([
    ['non-object item', 'x'],
    ['array item', []],
    ['extra item key', { ...item, extra: 1 }],
    ['empty id', { ...item, id: '' }],
    ['long id', { ...item, id: 'i'.repeat(129) }],
    ['empty userId', { ...item, userId: '' }],
    ['long userId', { ...item, userId: 'u'.repeat(129) }],
    ['empty type', { ...item, type: '' }],
    ['long type', { ...item, type: 't'.repeat(81) }],
    ['non-string title', { ...item, title: 1 }],
    ['long title', { ...item, title: 't'.repeat(501) }],
    ['non-string body', { ...item, body: 1 }],
    ['long body', { ...item, body: 'b'.repeat(2001) }],
    ['array data', { ...item, data: [] }],
    ['string data', { ...item, data: 'x' }],
  ])('rejects the item: %s', (_n, bad) => {
    expect(errOf(parseOutboxNotificationsRequest({ eventId: 'e', notifications: [bad] }))).toBe(
      'invalid outbox notification item'
    );
  });
  it('rejects duplicate notification ids', () => {
    expect(
      errOf(parseOutboxNotificationsRequest({ eventId: 'e', notifications: [item, { ...item }] }))
    ).toBe('invalid outbox notification item');
  });
  it('allows boundary lengths', () => {
    const b = { id: 'i'.repeat(128), userId: 'u'.repeat(128), type: 't'.repeat(80), title: 't'.repeat(500), body: 'b'.repeat(2000), data: null };
    expect(parseOutboxNotificationsRequest({ eventId: 'e'.repeat(128), notifications: [b] }).ok).toBe(true);
  });
});

describe('parseDurableNotificationsRequest', () => {
  it('accepts a list of ids', () => {
    expect(parseDurableNotificationsRequest({ notificationIds: ['a', 'b'] })).toEqual({
      ok: true,
      value: { notificationIds: ['a', 'b'] },
    });
  });
  it('accepts an empty list', () => {
    expect(parseDurableNotificationsRequest({ notificationIds: [] }).ok).toBe(true);
  });
  it('accepts 500 ids and rejects 501', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);
    expect(parseDurableNotificationsRequest({ notificationIds: ids(500) }).ok).toBe(true);
    expect(errOf(parseDurableNotificationsRequest({ notificationIds: ids(501) }))).toBe(
      'invalid durable notification callback'
    );
  });
  it.each([
    ['null', null],
    ['array', []],
    ['extra key', { notificationIds: [], x: 1 }],
    ['missing list', {}],
    ['list not array', { notificationIds: 'a' }],
  ])('rejects %s', (_n, body) => {
    expect(errOf(parseDurableNotificationsRequest(body))).toBe('invalid durable notification callback');
  });
  it.each([
    ['empty id', ['']],
    ['long id', ['x'.repeat(129)]],
    ['number id', [1]],
    ['duplicate id', ['a', 'a']],
    ['null id', [null]],
  ])('rejects the ID: %s', (_n, ids) => {
    expect(errOf(parseDurableNotificationsRequest({ notificationIds: ids }))).toBe(
      'invalid durable notification ID'
    );
  });
});

describe('parsePushTargetRequest', () => {
  const base = { channel: 'FCM', userId: 'u1', targetId: 't1', payload: { title: 'Hi' } };
  const bad = 'invalid push target request';
  it('accepts a minimal payload and defaults the body to empty', () => {
    expect(parsePushTargetRequest(base)).toEqual({
      ok: true,
      value: { channel: 'FCM', userId: 'u1', targetId: 't1', payload: { title: 'Hi', body: '' } },
    });
  });
  it('accepts WEB_PUSH', () => {
    expect(parsePushTargetRequest({ ...base, channel: 'WEB_PUSH' }).ok).toBe(true);
  });
  it('keeps every optional field that has the right type', () => {
    const payload = { title: 'T', body: 'B', url: '/u', tag: 'tg', image: 'i.png', type: 'x', urgent: true, bypassQuietHours: false };
    const r: any = parsePushTargetRequest({ ...base, payload });
    expect(r.value.payload).toEqual(payload);
  });
  it('drops null optional strings', () => {
    const r: any = parsePushTargetRequest({
      ...base,
      payload: { title: 'T', body: null, url: null, tag: null, image: null, type: null },
    });
    expect(r.value.payload).toEqual({ title: 'T', body: '' });
  });
  it.each([
    ['null', null],
    ['array', []],
    ['extra top key', { ...base, extra: 1 }],
    ['no payload', { channel: 'FCM', userId: 'u', targetId: 't' }],
    ['array payload', { ...base, payload: [] }],
    ['null payload', { ...base, payload: null }],
    ['extra payload key', { ...base, payload: { title: 'T', evil: 1 } }],
    ['bad channel', { ...base, channel: 'SMS' }],
    ['lowercase channel', { ...base, channel: 'fcm' }],
    ['empty userId', { ...base, userId: '' }],
    ['long userId', { ...base, userId: 'u'.repeat(129) }],
    ['numeric userId', { ...base, userId: 1 }],
    ['empty targetId', { ...base, targetId: '' }],
    ['long targetId', { ...base, targetId: 't'.repeat(129) }],
    ['missing title', { ...base, payload: {} }],
    ['blank title', { ...base, payload: { title: '   ' } }],
    ['long title', { ...base, payload: { title: 't'.repeat(257) } }],
    ['numeric title', { ...base, payload: { title: 1 } }],
    ['long body', { ...base, payload: { title: 'T', body: 'b'.repeat(4097) } }],
    ['numeric body', { ...base, payload: { title: 'T', body: 1 } }],
    ['long url', { ...base, payload: { title: 'T', url: 'u'.repeat(2049) } }],
    ['long tag', { ...base, payload: { title: 'T', tag: 't'.repeat(257) } }],
    ['long image', { ...base, payload: { title: 'T', image: 'i'.repeat(2049) } }],
    ['long type', { ...base, payload: { title: 'T', type: 't'.repeat(81) } }],
    ['string urgent', { ...base, payload: { title: 'T', urgent: 'yes' } }],
    ['string bypass', { ...base, payload: { title: 'T', bypassQuietHours: 1 } }],
  ])('rejects %s', (_n, body) => {
    expect(errOf(parsePushTargetRequest(body))).toBe(bad);
  });
  it('allows boundary lengths', () => {
    const payload = { title: 't'.repeat(256), body: 'b'.repeat(4096), url: 'u'.repeat(2048), tag: 't'.repeat(256), image: 'i'.repeat(2048), type: 't'.repeat(80) };
    expect(parsePushTargetRequest({ ...base, userId: 'u'.repeat(128), targetId: 't'.repeat(128), payload }).ok).toBe(true);
  });
  it('does not mutate the input', () => {
    const input = JSON.parse(JSON.stringify(base));
    parsePushTargetRequest(input);
    expect(input).toEqual(base);
  });
});
