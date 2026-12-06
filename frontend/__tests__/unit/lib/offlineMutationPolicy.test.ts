/**
 * __tests__/unit/lib/offlineMutationPolicy.test.ts
 */
import { describe, it, expect } from 'vitest';
import { isOfflineMutationQueueAllowed } from '@/lib/offlineMutationPolicy';
import { QUEUE_UPDATED_EVENT } from '@/lib/offlineQueueEvents';

const post = (url: string, operationId = 'op-1') =>
  isOfflineMutationQueueAllowed({ url, method: 'POST', operationId });

describe('isOfflineMutationQueueAllowed', () => {
  it('rejects malformed URLs and non-api paths', () => {
    expect(post('://not-a-url')).toBe(false);
    expect(post('https://x.example/other/path')).toBe(false);
  });

  it('rejects read-only methods', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(
        isOfflineMutationQueueAllowed({ url: '/api/v1/ads', method, operationId: 'op' }),
      ).toBe(false);
    }
  });

  it('never queues auth, payments, checkout, appointments, analytics, presence, csrf or favorites', () => {
    const blocked = [
      '/api/v1/auth/login',
      '/api/v1/payments/charge',
      '/api/v1/checkout',
      '/api/v1/appointments/1',
      '/api/v1/analytics/event',
      '/api/v1/presence/ping',
      '/api/v1/csrf',
      '/api/v1/favorites/123',
    ];
    for (const url of blocked) expect(post(url)).toBe(false);
  });

  it('queues conversation messages only with an operationId', () => {
    const base = '/api/v1/conversations/abc/messages';
    expect(isOfflineMutationQueueAllowed({ url: base, method: 'POST', operationId: 'op' })).toBe(true);
    expect(isOfflineMutationQueueAllowed({ url: base, method: 'POST' })).toBe(false);
    expect(isOfflineMutationQueueAllowed({ url: `${base}/image`, method: 'POST', operationId: 'op' })).toBe(true);
    // deeper paths under the message are not the send endpoint
    expect(isOfflineMutationQueueAllowed({ url: `${base}/read`, method: 'POST', operationId: 'op' })).toBe(false);
  });

  it('queues sales creates with POST + operationId only', () => {
    expect(post('/api/v1/sales')).toBe(true);
    expect(isOfflineMutationQueueAllowed({ url: '/api/v1/sales', method: 'POST' })).toBe(false);
    expect(isOfflineMutationQueueAllowed({ url: '/api/v1/sales', method: 'PUT', operationId: 'op' })).toBe(false);
  });

  it('queues exact create endpoints for ads/products/listings/requests with POST + operationId', () => {
    for (const url of [
      '/api/v1/ads',
      '/api/v1/products',
      '/api/v1/service-listings',
      '/api/v1/requests',
      '/api/v1/service-requests',
    ]) {
      expect(post(url)).toBe(true);
      expect(isOfflineMutationQueueAllowed({ url, method: 'POST' })).toBe(false);
      expect(isOfflineMutationQueueAllowed({ url, method: 'PATCH', operationId: 'op' })).toBe(false);
    }
  });

  it('refuses edits and deletes — they must never be replayed blindly', () => {
    expect(isOfflineMutationQueueAllowed({ url: '/api/v1/ads/123', method: 'PATCH', operationId: 'op' })).toBe(false);
    expect(isOfflineMutationQueueAllowed({ url: '/api/v1/products/9', method: 'DELETE', operationId: 'op' })).toBe(false);
  });

  it('accepts relative URLs and uppercase/lowercase methods', () => {
    expect(isOfflineMutationQueueAllowed({ url: '/api/v1/ads', method: 'post', operationId: 'op' })).toBe(true);
  });
});

describe('QUEUE_UPDATED_EVENT', () => {
  it('is the stable queue event name', () => {
    expect(QUEUE_UPDATED_EVENT).toBe('offline-queue:queued');
  });
});
