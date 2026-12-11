import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prepareProductImageIntents } from '@/api/direct-upload';

const post = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ apiClient: { post } }));
vi.mock('@/lib/networkPolicy', () => ({ getNetworkPolicy: () => ({ tier: 'fast' }) }));

const image = () => new File(['image'], 'product.webp', { type: 'image/webp' });
const response = (...publicIds: string[]) => ({ data: { data: { intents: publicIds.map((publicId) => ({ publicId })) } } });

beforeEach(() => post.mockReset());
afterEach(() => vi.useRealTimers());

describe('prepareProductImageIntents', () => {
  it('starts early and consumes one in-flight batch, even if fewer images remain', async () => {
    const signal = new AbortController().signal;
    post.mockResolvedValueOnce(response('one', 'two'));
    const prepared = prepareProductImageIntents([image(), image()], signal);
    expect(post).toHaveBeenCalledExactlyOnceWith('/media/direct/intents', { purpose: 'products', count: 2 }, { signal });
    await expect(prepared?.(1)).resolves.toEqual([{ publicId: 'one' }]);
    expect(prepared?.(1)).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not use a smaller, expired, or aborted batch', () => {
    vi.useFakeTimers();
    post.mockResolvedValue(response('one'));
    const scope = new AbortController();
    const prepared = prepareProductImageIntents([image()], scope.signal);
    expect(prepared?.(2)).toBeUndefined();
    vi.advanceTimersByTime(41 * 60_000);
    expect(prepared?.(1)).toBeUndefined();
    const fresh = prepareProductImageIntents([image()], scope.signal);
    scope.abort();
    expect(fresh?.(1)).toBeUndefined();
  });

  it('falls back to a fresh request when preparation failed', async () => {
    post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response('new'));
    const prepared = prepareProductImageIntents([image()], new AbortController().signal);
    await expect(prepared?.(1)).resolves.toEqual([{ publicId: 'new' }]);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
