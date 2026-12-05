import { readFileSync } from 'node:fs';
const readSrc = (rel: string) =>
  readFileSync(require('node:path').join(__dirname, '../../src', rel), 'utf8');
// The internal Go-worker endpoints now live in their own module and auth middleware, not app.ts.
const goWorkerEndpoints = [
  'modules/platform/internal-go-worker/internal-go-worker.routes.ts',
  'modules/platform/internal-go-worker/internal-go-worker.controller.ts',
  'modules/platform/internal-go-worker/internal-go-worker.validation.ts',
  'middlewares/goWorkerAuth.middleware.ts',
  'app.ts',
  'shared/notifications/notificationLifecycle.ts',
]
  .map(readSrc)
  .join('\n');
import { join } from 'node:path';

describe('Go-owned background workers with Express fallback', () => {
  const worker = readFileSync(join(__dirname, '../../src/shared/outbox/outbox.worker.ts'), 'utf8');
  const app = readFileSync(join(__dirname, '../../src/app.ts'), 'utf8');
  const marketplaceOrders = readFileSync(
    join(__dirname, '../../src/modules/commerce/marketplace-orders/marketplace-orders.service.ts'),
    'utf8'
  );

  it('uses an authenticated, bounded status probe and falls back when Go is unavailable', () => {
    expect(worker).toContain('/internal/outbox/worker-status');
    expect(worker).toContain('GO_WORKER_OUTBOX_PRIMARY_ENABLED');
    expect(worker).toContain(
      "process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED?.trim().toLowerCase() !== 'true'"
    );
    expect(worker).toContain('AbortSignal.timeout(2_000)');
    expect(worker).toContain('goOutboxPrimaryCached = false');
    expect(worker).toContain('const count = goPrimaryActive');
    expect(worker).toContain('processOutboxBatch(undefined, false, true)');
    expect(worker).toContain('const allowGoExecution = !primaryConfigured');
  });

  it('routes saved-search scans through Go with a bounded Express fallback', () => {
    expect(worker).toContain("event.eventType === 'SAVED_SEARCH_MATCH_SCAN'");
    expect(worker).toContain('tryExecuteSavedSearchScanPageInGo');
    expect(worker).toContain("'SAVED_SEARCH_MATCH_SCAN'");
    expect(worker).toContain('allowGoExecution = true');
    expect(worker).toContain('savedSearchMatchesEntity(search.filters, payload)');
    expect(worker).toContain(
      'cursor: searches.length ? searches[searches.length - 1]!.id : payload.cursor'
    );
  });

  it('keeps Express Push Dispatch as fallback until Go confirms its own worker is active', () => {
    expect(worker).toContain('GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED');
    expect(worker).toContain('/internal/push/dispatch/worker-status');
    expect(worker).toContain('const pushDispatchCount = goPushDispatchPrimaryActive');
    expect(worker).toContain(': await processPushDispatchBatch()');
    expect(worker).toContain('if (!goPrimaryActive)');
    expect(worker).toContain('pruneProcessedOutboxEvents()');
  });

  it('keeps future unsupported event types, including marketplace orders, on the Express consumer', () => {
    expect(worker).toContain('async function claimBatch(workerId: string, expressOnly = false)');
    expect(worker).toContain('${expressOnly} = false');
    expect(worker).toContain("'CACHE_GENERATION_BUMP'\n          )");
    expect(worker).toContain("event.eventType === 'MARKETPLACE_ORDER_NOTIFICATION'");
    expect(worker).toContain('processOutboxBatch(undefined, false, true)');
    expect(goWorkerEndpoints).toContain('publish-outbox-notifications');
  });

  it('persists marketplace-order notification intent in the order transaction', () => {
    expect(marketplaceOrders).toContain('await tx.outboxEvent.create');
    expect(marketplaceOrders).toContain("eventType: 'MARKETPLACE_ORDER_NOTIFICATION'");
    expect(marketplaceOrders).toContain('marketplace-order-created:${order.id}');
    expect(marketplaceOrders).toContain(
      'marketplace-order-status:${updatedOrder.id}:${updatedOrder.status}'
    );
    expect(marketplaceOrders).not.toContain('notificationEvents.onMarketplaceOrderCreated');
  });

  it('authenticates and bounds the Go-to-Express post-commit callback', () => {
    expect(goWorkerEndpoints).toContain('timingSafeEqual(expected, supplied)');
    expect(goWorkerEndpoints).toContain('body.notifications.length > 50');
    // unread-cache invalidation + SSE moved behind the notification dispatcher
    expect(goWorkerEndpoints).toContain('notificationDispatcher.publishDurable');
    expect(goWorkerEndpoints).toContain('publishNotificationEventsToMany');
  });
});

describe('Go-owned Notification Push Dispatch provider adapter', () => {
  const app = readFileSync(join(__dirname, '../../src/app.ts'), 'utf8');
  const worker = readFileSync(join(__dirname, '../../src/shared/outbox/outbox.worker.ts'), 'utf8');

  it('protects the provider adapter with the shared timing-safe worker token', () => {
    expect(goWorkerEndpoints).toContain("'/push-adapter/health'");
    expect(goWorkerEndpoints).toContain("'/send-push-target'");
    expect(goWorkerEndpoints).toContain('timingSafeEqual(expected, supplied)');
    expect(goWorkerEndpoints).toContain('pushService.sendToSubscriptionForOutbox');
    expect(goWorkerEndpoints).toContain('fcmPushService.sendToToken');
  });

  it('moves the push-dispatch consumer to Go only after a positive status response', () => {
    expect(worker).toContain('isGoPushDispatchPrimaryActive');
    expect(worker).toContain('GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED');
    expect(worker).toContain('AbortSignal.timeout(2_000)');
    expect(worker).toMatch(/goPushDispatchPrimaryActive\s*\?\s*0/);
    expect(worker).toContain('processPushDispatchBatch()');
  });
});
