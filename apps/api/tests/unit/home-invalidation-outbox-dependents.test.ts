import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOME_GEN_KEY,
  HOME_INVALIDATION_DEPENDENT_GEN_KEYS,
  RECS_GEN_KEY,
  withHomeInvalidationDependents,
} from '../../src/modules/discovery/home/home.cache.keys';

jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis.helper').fakeRedisModule());
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

/**
 * F1 (cache report): the durable retry path wrote HOME_GEN_KEY directly and never
 * ran the home-invalidation dependents, so after a Redis outage the recommendations
 * generation was left stale. The standalone outbox worker registers no listeners,
 * so the dependents must be expanded from data.
 */
describe('home invalidation dependents on the outbox retry path (F1)', () => {
  const src = (rel: string) => readFileSync(join(__dirname, '../../src', rel), 'utf8');

  it('declares the recommendations generation as a dependent of the homepage generation', () => {
    expect(RECS_GEN_KEY).toBe('recs:gen');
    expect(HOME_INVALIDATION_DEPENDENT_GEN_KEYS).toContain(RECS_GEN_KEY);
  });

  it('adds the dependents when the homepage generation is a retry dependent', () => {
    expect(withHomeInvalidationDependents([HOME_GEN_KEY])).toEqual([HOME_GEN_KEY, RECS_GEN_KEY]);
  });

  it('keeps payload order, de-duplicates, and leaves unrelated payloads untouched', () => {
    expect(withHomeInvalidationDependents([HOME_GEN_KEY, RECS_GEN_KEY])).toEqual([
      HOME_GEN_KEY,
      RECS_GEN_KEY,
    ]);
    expect(withHomeInvalidationDependents(['x:gen', HOME_GEN_KEY])).toEqual([
      'x:gen',
      HOME_GEN_KEY,
      RECS_GEN_KEY,
    ]);
    expect(withHomeInvalidationDependents(['x:gen'])).toEqual(['x:gen']);
    expect(withHomeInvalidationDependents(undefined)).toEqual([]);
    expect(withHomeInvalidationDependents([])).toEqual([]);
  });

  it('is applied by the outbox CACHE_GENERATION_BUMP handler and fails the event if a bump fails', () => {
    const worker = src('shared/outbox/outbox.worker.ts');
    expect(worker).toContain('withHomeInvalidationDependents');
    expect(worker).toContain('Redis dependent generation bump failed');
  });

  it('shares one dependents list between the in-process listener and the outbox path', () => {
    const recs = src('modules/discovery/recommendations/recommendations.cache.ts');
    expect(recs).toContain('HOME_INVALIDATION_DEPENDENT_GEN_KEYS');
    expect(recs).not.toMatch(/export const RECS_GEN_KEY\s*=/);
  });
});
