/**
 * Unit tests for the home API wrapper.
 * Place under: frontend/__tests__/api/home.api.test.ts
 * Run: npx vitest run __tests__/api/home.api.test.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/api/client', () => ({
  apiClient: { get: mocks.get },
}));

import { homeApi } from '@/api/home.api';

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({ data: {} });
});

describe('homeApi.getHomepage', () => {
  it('calls GET /home without params when no city is resolved', async () => {
    await homeApi.getHomepage();
    expect(mocks.get).toHaveBeenCalledWith('/home', { params: undefined });
  });

  it('passes the city through the homeFeed filter profile', async () => {
    await homeApi.getHomepage('غزة');
    const [path, config] = mocks.get.mock.calls[0];
    expect(path).toBe('/home');
    expect(config.params).toBeDefined();
    const params = config.params instanceof URLSearchParams ? config.params : new URLSearchParams(config.params);
    expect(params.get('city')).toBe('غزة');
  });

  it('forwards extra request config', async () => {
    await homeApi.getHomepage(undefined, { signal: 'sig' as never });
    expect(mocks.get).toHaveBeenCalledWith('/home', { signal: 'sig', params: undefined });
  });
});
