import { describe, it, expect, beforeEach, vi } from 'vitest';

const m = vi.hoisted(() => ({
  acknowledgeMutation: vi.fn(),
  claimMutation: vi.fn(),
  getOldestOutboxMutation: vi.fn(),
  listAllOutboxMutations: vi.fn(),
  markMutationFailed: vi.fn(),
  renewMutationLease: vi.fn(),
  recoverExpiredOutboxLeases: vi.fn(),
  sendOutboxCreateAd: vi.fn(),
  sendOutboxDeleteAd: vi.fn(),
  sendOutboxUpdateAd: vi.fn(),
}));

vi.mock('@/storage/mutation-outbox', () => ({
  acknowledgeMutation: m.acknowledgeMutation,
  claimMutation: m.claimMutation,
  getOldestOutboxMutation: m.getOldestOutboxMutation,
  listAllOutboxMutations: m.listAllOutboxMutations,
  markMutationFailed: m.markMutationFailed,
  renewMutationLease: m.renewMutationLease,
  recoverExpiredOutboxLeases: m.recoverExpiredOutboxLeases,
}));
vi.mock('@/storage/outbox-transport', () => ({
  sendOutboxCreateAd: m.sendOutboxCreateAd,
  sendOutboxDeleteAd: m.sendOutboxDeleteAd,
  sendOutboxUpdateAd: m.sendOutboxUpdateAd,
}));

import { ApiError } from '@/api/client';
import { syncNextOutboxMutation } from '@/storage/outbox-sync';

function item(operation: string) {
  return {
    id: 'op-1',
    ownerId: 'user-1',
    operation,
    resourceId: 'ad-1',
    payloadJson: '{}',
    idempotencyKey: 'key-1',
    state: 'pending',
    attempts: 0,
    createdAt: Date.now() - 1000,
    lastError: null,
    nextAttemptAt: 0,
  };
}

describe('outbox sync: 404 on delete-ad', () => {
  beforeEach(() => {
    Object.values(m).forEach((f) => f.mockReset());
    m.recoverExpiredOutboxLeases.mockResolvedValue(undefined);
    m.renewMutationLease.mockResolvedValue(true);
    m.acknowledgeMutation.mockResolvedValue(true);
    m.markMutationFailed.mockResolvedValue(undefined);
  });

  it('acknowledges the row (success) when delete-ad gets 404, no retry scheduled', async () => {
    const row = item('delete-ad');
    m.getOldestOutboxMutation.mockResolvedValue(row);
    m.claimMutation.mockResolvedValue({ ...row, state: 'processing' });
    m.sendOutboxDeleteAd.mockRejectedValue(new ApiError('Ad not found', 404, undefined, 'AD_NOT_FOUND'));

    const result = await syncNextOutboxMutation('tok', 'csrf', 'user-1');

    expect(result).toEqual({ status: 'synced', id: 'op-1', acknowledged: true });
    expect(m.acknowledgeMutation).toHaveBeenCalledTimes(1);
    expect(m.markMutationFailed).not.toHaveBeenCalled();
  });

  it('still schedules a retry for a 500 on delete-ad', async () => {
    const row = item('delete-ad');
    m.getOldestOutboxMutation.mockResolvedValue(row);
    m.claimMutation.mockResolvedValue({ ...row, state: 'processing' });
    m.sendOutboxDeleteAd.mockRejectedValue(new ApiError('boom', 500));

    const result = await syncNextOutboxMutation('tok', 'csrf', 'user-1');

    expect(result.status).toBe('retry-scheduled');
    expect(m.acknowledgeMutation).not.toHaveBeenCalled();
    expect(m.markMutationFailed).toHaveBeenCalledTimes(1);
  });

  it('does not treat a 404 without AD_NOT_FOUND on delete-ad (proxy/route 404) as success', async () => {
    const row = item('delete-ad');
    m.getOldestOutboxMutation.mockResolvedValue(row);
    m.claimMutation.mockResolvedValue({ ...row, state: 'processing' });
    m.sendOutboxDeleteAd.mockRejectedValue(new ApiError('Not found', 404));

    const result = await syncNextOutboxMutation('tok', 'csrf', 'user-1');

    expect(result.status).toBe('retry-scheduled');
    expect(m.acknowledgeMutation).not.toHaveBeenCalled();
  });

  it('does not treat 404 on update-ad as success', async () => {
    const row = item('update-ad');
    m.getOldestOutboxMutation.mockResolvedValue(row);
    m.claimMutation.mockResolvedValue({ ...row, state: 'processing' });
    m.sendOutboxUpdateAd.mockRejectedValue(new ApiError('Ad not found', 404, undefined, 'AD_NOT_FOUND'));

    const result = await syncNextOutboxMutation('tok', 'csrf', 'user-1');

    expect(result.status).toBe('retry-scheduled');
    expect(m.acknowledgeMutation).not.toHaveBeenCalled();
  });
});
