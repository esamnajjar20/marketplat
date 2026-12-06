/**
 * __tests__/unit/api/home.api.test.ts
 * Homepage aggregate client: city param is only sent when resolved.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ apiClient: { get } }));

import { homeApi } from '@/api/home.api';

beforeEach(() => get.mockReset().mockResolvedValue({ data: {} }));

describe('homeApi.getHomepage', () => {
  it('requests /home without params when no city is resolved', async () => {
    await homeApi.getHomepage();
    expect(get).toHaveBeenCalledWith('/home', { params: undefined });
  });

  it('sends the city through the homeFeed filter profile', async () => {
    await homeApi.getHomepage('غزة');
    const [, config] = get.mock.calls[0];
    expect(config.params).toBeInstanceOf(URLSearchParams);
    expect(config.params.get('city')).toBe('غزة');
  });

  it('forwards request config (e.g. abort signal)', async () => {
    const controller = new AbortController();
    await homeApi.getHomepage(undefined, { signal: controller.signal } as never);
    expect(get).toHaveBeenCalledWith('/home', expect.objectContaining({ signal: controller.signal }));
  });
});
