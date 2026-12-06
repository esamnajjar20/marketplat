/**
 * __tests__/unit/api/marketplaceOrders.api.test.ts
 * Marketplace orders client: endpoints, filter-profile serialization and
 * id encoding.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const get = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ apiClient: { get, patch } }));

import { marketplaceOrdersApi } from '@/api/marketplaceOrders.api';

beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: {} });
  patch.mockReset().mockResolvedValue({ data: {} });
});

describe('marketplaceOrdersApi', () => {
  it('listMine requests /orders/mine through the marketplaceOrders filter profile', async () => {
    await marketplaceOrdersApi.listMine({ page: 2, status: 'DELIVERED' });
    const [url, config] = get.mock.calls[0];
    expect(url).toBe('/orders/mine');
    expect(config.params).toBeInstanceOf(URLSearchParams);
    expect(config.params.get('page')).toBe('2');
    expect(config.params.get('status')).toBe('DELIVERED');
  });

  it('listMine drops keys outside the profile contract', async () => {
    await marketplaceOrdersApi.listMine({ status: 'OPEN', bogus: 'x' } as never);
    const [, config] = get.mock.calls[0];
    expect(config.params.get('status')).toBe('OPEN');
    expect(config.params.get('bogus')).toBeNull();
  });

  it('listForStore requests /orders/seller and forwards the abort signal', async () => {
    const controller = new AbortController();
    await marketplaceOrdersApi.listForStore({ limit: 20 }, { signal: controller.signal });
    const [url, config] = get.mock.calls[0];
    expect(url).toBe('/orders/seller');
    expect(config.signal).toBe(controller.signal);
    expect(config.params.get('limit')).toBe('20');
  });

  it('getById URL-encodes the order id', async () => {
    await marketplaceOrdersApi.getById('a/b');
    expect(get).toHaveBeenCalledWith('/orders/a%2Fb', undefined);
  });

  it('updateStatus patches the status endpoint with the note', async () => {
    await marketplaceOrdersApi.updateStatus('o1', 'SHIPPED' as never, 'في الطريق');
    expect(patch).toHaveBeenCalledWith('/orders/o1/status', {
      status: 'SHIPPED', sellerNote: 'في الطريق',
    });
  });

  it('updateStatus sends sellerNote as undefined when omitted', async () => {
    await marketplaceOrdersApi.updateStatus('o2', 'CANCELLED' as never);
    expect(patch).toHaveBeenCalledWith('/orders/o2/status', {
      status: 'CANCELLED', sellerNote: undefined,
    });
  });
});
