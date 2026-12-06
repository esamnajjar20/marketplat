import { z } from 'zod';
import { NOTIFICATION_CATEGORY_IDS, NOTIFICATION_TYPES } from '../notifications';

/** Zod validators for the notification contract (constants stay zod-free in ../notifications). */
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export const notificationCategorySchema = z.enum(NOTIFICATION_CATEGORY_IDS);

export const notificationPushPayloadSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(5000),
  url: z.string().max(2048).optional(),
  tag: z.string().max(128).optional(),
  image: z.string().max(2048).optional(),
  urgent: z.boolean().optional(),
  type: z.string().max(80).optional(),
  bypassQuietHours: z.boolean().optional(),
});

const quietHoursTimeSchema = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm').optional();
export const notificationPreferencesPatchSchema = z.object({
  newMessage: z.boolean().optional(),
  adViews: z.boolean().optional(),
  favAdUpdated: z.boolean().optional(),
  promotions: z.boolean().optional(),
  myPromotions: z.boolean().optional(),
  savedSearch: z.boolean().optional(),
  storeUpdates: z.boolean().optional(),
  followUpdates: z.boolean().optional(),
  serviceQuotes: z.boolean().optional(),
  salesAlerts: z.boolean().optional(),
  lowStockAlerts: z.boolean().optional(),
  installmentAlerts: z.boolean().optional(),
  debtAlerts: z.boolean().optional(),
  weeklySalesReport: z.boolean().optional(),
  emailFallback: z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: quietHoursTimeSchema,
  quietHoursEnd: quietHoursTimeSchema,
  quietHoursAllowUrgent: z.boolean().optional(),
  quietHoursTimeZone: z.string().max(64).refine(tz => {
    try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; }
    catch { return false; }
  }, 'Invalid time zone').optional(),
}).refine(value => Object.keys(value).length > 0, {
  message: 'At least one preference must be provided',
});

export type NotificationPreferencesPatch = z.infer<typeof notificationPreferencesPatchSchema>;
