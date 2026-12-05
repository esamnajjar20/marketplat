import type { Request, Response } from 'express';
import { prisma } from '../../../config/prisma';
import { runProductionScheduledJob } from '../../../scripts/childJobRunner';
import { fcmDeviceTokensRepository } from '../../../shared/notifications/fcmDeviceTokensRepository';
import { fcmPushService } from '../../../shared/notifications/fcmPushService';
import { pushService } from '../../../shared/notifications/pushService';
import { logger } from '../../../shared/observability/logger';
import { notificationDispatcher } from '../../../shared/notifications/notificationDispatcher';
import { marketplaceOrdersService } from '../../commerce/marketplace-orders/marketplace-orders.service';
import { processNotificationEmailFallback } from '../../../shared/email/processNotificationEmailFallback';
import { favoritesRepository } from '../../engagement/favorites/favorites.repository';
import { notificationEvents } from '../../engagement/notifications';
import {
  parseDurableNotificationsRequest,
  parseOutboxNotificationsRequest,
  parsePushTargetRequest,
  parseScheduledJobRequest,
} from './internal-go-worker.validation';

/**
 * Handlers for the callbacks the Go-owned worker makes into this process.
 * Authentication is applied by the router (requireGoWorkerToken); these
 * handlers only validate the body and delegate.
 */
export const internalGoWorkerController = {
  /**
   * Internal adapter called only by the Go-owned scheduler. It accepts an
   * allowlisted script name, never an arbitrary command/path, and executes the
   * compiled production script so its existing Go-first/Express-fallback and
   * post-commit hooks remain unchanged.
   */
  async runScheduledJob(req: Request, res: Response): Promise<void> {
    const parsed = parseScheduledJobRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { jobName, scheduledFor } = parsed.value;
    const controller = new AbortController();
    const abortOnDisconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once('aborted', abortOnDisconnect);
    res.once('close', abortOnDisconnect);

    try {
      await runProductionScheduledJob(jobName, scheduledFor, controller.signal);
      if (!res.headersSent && !res.destroyed) {
        res.status(200).json({ jobName, scheduledFor, status: 'completed' });
      }
    } catch (error) {
      logger.error('Go-owned scheduled job adapter failed', {
        jobName,
        scheduledFor,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent && !res.destroyed)
        res.status(500).json({ error: 'scheduled job failed' });
    } finally {
      req.off('aborted', abortOnDisconnect);
      res.off('close', abortOnDisconnect);
    }
  },

  /**
   * Post-commit adapter used when Go owns Outbox processing. Database rows and
   * push-dispatch intents have already committed in Go; Express retains Redis
   * unread-cache invalidation and SSE/pub-sub because those publishers are
   * process-aware and already coordinate API instances through Redis.
   */
  async publishOutboxNotifications(req: Request, res: Response): Promise<void> {
    const parsed = parseOutboxNotificationsRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { eventId, notifications } = parsed.value;
    await notificationDispatcher.publishCreatedStrict(notifications, `go-worker outbox:${eventId}`);
    res.status(200).json({ eventId, published: notifications.length, durable: true });
  },

  /**
   * Post-commit read-side fan-out for durable notifications created directly
   * by Go jobs. The notification and push-dispatch rows are already committed;
   * this only invalidates unread-count caches and publishes SSE events.
   */
  async publishDurableNotifications(req: Request, res: Response): Promise<void> {
    const parsed = parseDurableNotificationsRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { notificationIds } = parsed.value;
    await notificationDispatcher.publishDurable(prisma, notificationIds, 'inventory-monitor');
    res.status(200).json({ accepted: notificationIds.length });
  },

  /** Applies the existing user preference, quiet-hours, presence and digest rules. */
  async processEmailFallback(req: Request, res: Response): Promise<void> {
    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const deferrals = Number.isInteger(req.body?.deferrals) ? req.body.deferrals : 0;
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId.trim() : '';
    if (!userId || userId.length > 128 || deferrals < 0 || deferrals > 2 || jobId.length > 128) {
      res.status(400).json({ error: 'invalid email fallback request' });
      return;
    }
    await processNotificationEmailFallback(userId, deferrals, jobId || undefined);
    res.status(200).json({ userId, status: 'processed' });
  },

  /**
   * Safe replay adapter for the two favorited-ad fan-outs. Their notification
   * rows use taskId+recipient idempotency keys, so retries after partial commits
   * do not create duplicate in-app notifications or repeat pushes.
   */
  async replayFailedTask(req: Request, res: Response): Promise<void> {
    const taskId = typeof req.body?.taskId === 'string' ? req.body.taskId.trim() : '';
    const taskType = typeof req.body?.taskType === 'string' ? req.body.taskType : '';
    const payload =
      req.body?.payload && typeof req.body.payload === 'object' && !Array.isArray(req.body.payload)
        ? (req.body.payload as Record<string, unknown>)
        : null;
    const adId = typeof payload?.adId === 'string' ? payload.adId.trim() : '';
    const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
    if (
      !taskId ||
      taskId.length > 128 ||
      !payload ||
      !adId ||
      adId.length > 128 ||
      !title ||
      title.length > 256
    ) {
      res.status(400).json({ error: 'invalid failed-task replay payload' });
      return;
    }
    const recipients = favoritesRepository.findUserIdsByAdId(adId);
    if (taskType === 'FAVORITED_AD_PRICE_CHANGED') {
      const result = await notificationEvents.onFavoritedAdPriceChanged(
        recipients,
        adId,
        title,
        undefined,
        taskId
      );
      res.status(200).json({ taskId, status: 'replayed', notificationsCreated: result.count });
      return;
    }
    if (taskType === 'FAVORITED_AD_SOLD') {
      const result = await notificationEvents.onFavoritedAdSold(
        recipients,
        adId,
        title,
        undefined,
        taskId
      );
      res.status(200).json({ taskId, status: 'replayed', notificationsCreated: result.count });
      return;
    }
    res.status(422).json({ error: 'task type is not eligible for automatic replay' });
  },

  /**
   * Marketplace expiration adapter. Go owns discovery, durable retry and
   * scheduling; Express executes the existing serializable domain transition
   * so stock restoration, stock-movement audit and outbox notification stay
   * transactionally identical to a buyer cancellation.
   */
  async expireMarketplaceOrder(req: Request, res: Response): Promise<void> {
    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    if (!orderId || orderId.length > 128) {
      res.status(400).json({ error: 'invalid orderId' });
      return;
    }
    const order = await prisma.marketplaceOrder.findUnique({
      where: { id: orderId },
      select: { buyerId: true, status: true, paymentStatus: true, paymentMethod: true },
    });
    if (!order) {
      res.status(200).json({ orderId, status: 'skipped', reason: 'not_found' });
      return;
    }
    if (
      order.status !== 'PENDING' ||
      order.paymentStatus !== 'UNPAID' ||
      order.paymentMethod === 'CASH_ON_DELIVERY'
    ) {
      res.status(200).json({ orderId, status: 'skipped', reason: 'no_longer_eligible' });
      return;
    }
    try {
      await marketplaceOrdersService.updateStatus(order.buyerId, orderId, 'CANCELLED');
      res.status(200).json({ orderId, status: 'expired' });
    } catch (error) {
      // A user or seller may have advanced the order between Go's scan and
      // this transaction. Re-read before deciding whether this is a retryable
      // failure or a completed no-op.
      const latest = await prisma.marketplaceOrder.findUnique({
        where: { id: orderId },
        select: { status: true },
      });
      if (!latest || latest.status !== 'PENDING') {
        res.status(200).json({ orderId, status: 'skipped', reason: 'concurrent_transition' });
        return;
      }
      throw error;
    }
  },

  /**
   * Readiness probe for the authenticated Go push worker. Confirms the API's
   * narrow provider adapter is deployed before Go may pause the Express
   * fallback consumer. Auth is enforced by the router.
   */
  pushAdapterHealth(_req: Request, res: Response): void {
    res.status(200).json({ ready: true });
  },

  /**
   * Per-target provider adapter used by the Go-owned durable push dispatcher.
   * Go owns claims, target leases, retry timing and delivery ledger; Express
   * retains the Web Push cryptography/VAPID implementation and the Firebase
   * Admin fallback when Go does not have a valid service account.
   */
  async sendPushTarget(req: Request, res: Response): Promise<void> {
    const parsed = parsePushTargetRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { channel, userId, targetId, payload } = parsed.value;
    try {
      let outcome: string;
      if (channel === 'WEB_PUSH') {
        outcome = await pushService.sendToSubscriptionForOutbox(targetId, userId, payload);
      } else {
        const token = await fcmDeviceTokensRepository.findByIdForUser(targetId, userId);
        outcome = token
          ? await fcmPushService.sendToToken(token, {
              title: payload.title,
              body: payload.body,
              url: payload.url,
              tag: payload.tag,
            })
          : 'missing';
      }
      res.status(200).json({ outcome });
    } catch (error) {
      logger.warn('Go push provider adapter failed; durable target will retry', {
        channel,
        targetId,
        error: error instanceof Error ? error.message : String(error),
      });
      res.status(503).json({ error: 'push provider adapter unavailable' });
    }
  },
};
