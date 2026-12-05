import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the IndexedDB draft store, so the real salesSync
// logic (conflict handling, retry, discard) runs end to end.
const drafts = new Map<string, any>();
const create = vi.fn();
const getUser = vi.fn<() => string | null>(() => 'user-1');

vi.mock('@/api/sales.api', () => ({ salesApi: { create: (...a: unknown[]) => create(...a) } }));
vi.mock('@/lib/offlineUserScope', () => ({ getCurrentOfflineUserId: () => getUser() }));
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline: () => false }));
vi.mock('@/lib/sales-offline/salesDraftStore', () => ({
  createSalesDraft: async (userId: string, operationId: string, payload: unknown) => {
    drafts.set(operationId, { id: operationId, operationId, userId, payload, status: 'pending', createdAt: 1, updatedAt: 1 });
  },
  getSalesDraft: async (operationId: string) => drafts.get(operationId),
  updateSalesDraft: async (operationId: string, _u: string, patch: object) => {
    const cur = drafts.get(operationId);
    if (cur) drafts.set(operationId, { ...cur, ...patch });
  },
  deleteSalesDraft: async (operationId: string) => { drafts.delete(operationId); },
  listSalesDrafts: async () => [...drafts.values()],
}));

import {
  SALE_ALREADY_RECORDED_MESSAGE,
  createSaleWithOfflineSupport,
  resolveSalesConflict,
  syncSalesDraft,
} from '@/lib/sales-offline/salesSync';

const payload = { entityType: 'FREE', entityTitle: 'x', quantity: 3, unitPrice: 25 } as any;

// Shape of the already-parsed error that apiClient rejects with (see errorParser.ts).
const conflictError = {
  statusCode: 409,
  code: 'SALE_OPERATION_CONFLICT',
  message: 'يوجد تعارض في البيانات',
  meta: { existingSaleId: 'sale-existing' },
};

describe('sales offline sync: operation id conflict', () => {
  beforeEach(() => {
    drafts.clear();
    create.mockReset();
    getUser.mockReturnValue('user-1');
  });

  it('keeps the draft as a conflict with the existing sale id and an "already recorded" message', async () => {
    create.mockRejectedValue(conflictError);
    await expect(createSaleWithOfflineSupport('user-1', payload, 'op-1')).rejects.toBe(conflictError);
    const draft = drafts.get('op-1');
    expect(draft.status).toBe('conflict');
    expect(draft.lastError).toEqual({
      status: 409,
      code: 'SALE_OPERATION_CONFLICT',
      existingSaleId: 'sale-existing',
      message: SALE_ALREADY_RECORDED_MESSAGE,
    });
  });

  it('does not resend the sale when retry is pressed on this conflict', async () => {
    create.mockRejectedValue(conflictError);
    await expect(createSaleWithOfflineSupport('user-1', payload, 'op-1')).rejects.toBeDefined();
    create.mockClear();
    await resolveSalesConflict('op-1', 'retry');
    expect(create).not.toHaveBeenCalled();
    expect(drafts.get('op-1').status).toBe('conflict');
  });

  it('discard removes the draft', async () => {
    create.mockRejectedValue(conflictError);
    await expect(createSaleWithOfflineSupport('user-1', payload, 'op-1')).rejects.toBeDefined();
    await resolveSalesConflict('op-1', 'discard');
    expect(drafts.has('op-1')).toBe(false);
  });

  it('still retries other conflicts (for example a stock conflict) as before', async () => {
    create.mockRejectedValueOnce({ statusCode: 409, code: 'INSUFFICIENT_STOCK', message: 'stock' });
    await expect(createSaleWithOfflineSupport('user-1', payload, 'op-2')).rejects.toBeDefined();
    expect(drafts.get('op-2').status).toBe('conflict');
    expect(drafts.get('op-2').lastError.code).toBeUndefined();
    create.mockResolvedValueOnce({ data: { data: { id: 'sale-new' } } });
    await resolveSalesConflict('op-2', 'retry');
    expect(create).toHaveBeenCalledTimes(2);
    expect(drafts.has('op-2')).toBe(false); // synced, draft removed
  });

  it('background sync marks the same conflict and keeps the draft', async () => {
    drafts.set('op-3', { id: 'op-3', operationId: 'op-3', userId: 'user-1', payload, status: 'pending', createdAt: 1, updatedAt: 1 });
    create.mockRejectedValue(conflictError);
    const result = await syncSalesDraft(drafts.get('op-3'));
    expect(result).toMatchObject({ ok: false, conflict: true });
    expect(drafts.get('op-3').lastError?.existingSaleId).toBe('sale-existing');
  });
});
