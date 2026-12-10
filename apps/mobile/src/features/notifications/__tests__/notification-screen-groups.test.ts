import { describe, expect, it } from 'vitest';
import { groupNotificationRows } from '../../../components/notifications/notification-groups';

// In December, midnight in Gaza is 22:00 UTC.
const now = new Date('2026-12-10T22:02:00Z');
const make = (id: string, createdAt: string) => ({ id, createdAt });

describe('notification screen timeline', () => {
  it('places boundaries by the market date instead of midnight UTC', () => {
    const page = [make('a', '2026-12-10T22:01:00Z'), make('b', '2026-12-10T22:00:00Z'), make('c', '2026-12-10T21:59:00Z'), make('d', '2026-12-09T21:59:00Z')];
    expect(groupNotificationRows(page, now).map(({ group }) => group)).toEqual(['today', undefined, 'yesterday', 'older']);
  });

  it('preserves order across pages and avoids a second header in the same group', () => {
    const page1 = [make('a', '2026-12-08T22:00:00Z')];
    const page2 = [make('b', '2026-12-02T22:00:00Z')];
    expect(groupNotificationRows([...page1, ...page2], now)).toEqual([
      { item: page1[0], group: 'older' }, { item: page2[0], group: undefined },
    ]);
  });

  it('leaves invalid and future-day timestamps undated without moving them', () => {
    const page = [make('invalid', 'not a date'), make('future', '2026-12-12T00:00:00Z'), make('known', '2026-12-10T22:00:00Z')];
    expect(groupNotificationRows(page, now)).toEqual([
      { item: page[0], group: 'undated' }, { item: page[1], group: undefined }, { item: page[2], group: 'today' },
    ]);
    expect(groupNotificationRows([], now)).toEqual([]);
  });
});
