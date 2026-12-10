import { getCalendarDayNumber } from '@marketplat/contracts/formatters';

export type NotificationGroup = 'today' | 'yesterday' | 'older' | 'undated';

function notificationDay(createdAt: string, today: number | null): NotificationGroup {
  const day = getCalendarDayNumber(createdAt);
  if (day === null || today === null || day > today) return 'undated';
  if (day === today) return 'today';
  return today - day === 1 ? 'yesterday' : 'older';
}

/** Only add a header at boundaries; keep the server's row order and append behavior. */
export function groupNotificationRows<T extends { createdAt: string }>(items: readonly T[], now = new Date()) {
  const today = getCalendarDayNumber(now);
  let previousDay: NotificationGroup | undefined;
  return items.map((item) => {
    const day = notificationDay(item.createdAt, today);
    const group = day === previousDay ? undefined : day;
    previousDay = day;
    return { item, group };
  });
}
