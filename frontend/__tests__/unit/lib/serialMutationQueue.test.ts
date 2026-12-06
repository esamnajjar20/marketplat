/**
 * __tests__/unit/lib/serialMutationQueue.test.ts
 * Per-entity FIFO for non-idempotent toggles: same key serializes,
 * different keys stay independent, failures never wedge the queue.
 */
import { describe, it, expect } from 'vitest';
import { runSerializedMutation } from '@/lib/serialMutationQueue';

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('runSerializedMutation', () => {
  it('runs operations for the same key in FIFO order', async () => {
    const order: string[] = [];
    const first = deferred<string>();
    const p1 = runSerializedMutation('ad-1', () => first.promise.then((v) => { order.push(v); return v; }));
    const p2 = runSerializedMutation('ad-1', async () => { order.push('second'); return 'second'; });
    first.resolve('first');
    await Promise.all([p1, p2]);
    expect(order).toEqual(['first', 'second']);
  });

  it('lets different keys run concurrently without waiting on each other', async () => {
    const slow = deferred<string>();
    const p1 = runSerializedMutation('ad-1', () => slow.promise);
    const p2 = runSerializedMutation('ad-2', async () => 'fast');
    await expect(p2).resolves.toBe('fast');
    slow.resolve('done');
    await expect(p1).resolves.toBe('done');
  });

  it('a rejected operation does not block or fail the next queued one', async () => {
    const p1 = runSerializedMutation('k', async () => { throw new Error('boom'); });
    const p2 = runSerializedMutation('k', async () => 'recovered');
    await expect(p1).rejects.toThrow('boom');
    await expect(p2).resolves.toBe('recovered');
  });

  it('returns the operation result to its own caller', async () => {
    await expect(runSerializedMutation('k', async () => 42)).resolves.toBe(42);
  });

  it('cleans up the slot so a later call starts a fresh chain', async () => {
    await runSerializedMutation('k', async () => 'a');
    await expect(runSerializedMutation('k', async () => 'b')).resolves.toBe('b');
  });
});
