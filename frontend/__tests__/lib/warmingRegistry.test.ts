/**
 * Unit tests for the warming job registry contract.
 * Place under: frontend/__tests__/lib/warmingRegistry.test.ts
 * Run: npx vitest run __tests__/lib/warmingRegistry.test.ts
 */

import { describe, it, expect } from 'vitest';
import { WARMING_REGISTRY, WARMING_JOB_IDS, getWarmingJob } from '@/lib/warmingRegistry';

describe('WARMING_REGISTRY', () => {
  it('registers exactly the two shell-warming jobs', () => {
    expect(WARMING_JOB_IDS).toEqual(['public-routes', 'personal-routes']);
    expect(Object.keys(WARMING_REGISTRY).sort()).toEqual(['personal-routes', 'public-routes']);
  });

  it('warms public routes before personal ones', () => {
    expect(WARMING_REGISTRY['public-routes'].order).toBeLessThan(WARMING_REGISTRY['personal-routes'].order);
    expect(WARMING_REGISTRY['public-routes'].priority).toBeGreaterThan(WARMING_REGISTRY['personal-routes'].priority);
  });

  it('requires auth only for personal routes', () => {
    expect(WARMING_REGISTRY['public-routes'].requiresAuth).toBe(false);
    expect(WARMING_REGISTRY['personal-routes'].requiresAuth).toBe(true);
  });

  it('declares a positive cost envelope for every job', () => {
    for (const id of WARMING_JOB_IDS) {
      const { cost } = WARMING_REGISTRY[id];
      expect(cost.requests).toBeGreaterThan(0);
      expect(cost.bytes).toBeGreaterThan(0);
      expect(cost.durationMs).toBeGreaterThan(0);
    }
  });

  it('getWarmingJob returns the registry entry by id', () => {
    expect(getWarmingJob('public-routes')).toBe(WARMING_REGISTRY['public-routes']);
    expect(getWarmingJob('personal-routes').id).toBe('personal-routes');
  });
});
