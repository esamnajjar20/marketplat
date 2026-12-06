/**
 * __tests__/unit/lib/imageOfflineHelpers.test.ts
 * Best-effort compression wrappers: per-file failure fallthrough, the 5s
 * hard cap, and the 4-image preview limit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const compressImageForPublish = vi.hoisted(() => vi.fn());
const compressImageForOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/imageOffline', () => ({ compressImageForPublish, compressImageForOffline }));

import { bestEffortCompressPublish, bestEffortCompressPreviews } from '@/lib/imageOfflineHelpers';

const fileOf = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const compressed = (name: string) => new File(['y'], name, { type: 'image/webp' });

beforeEach(() => {
  compressImageForPublish.mockReset().mockImplementation(async (f: File) => compressed(f.name));
  compressImageForOffline.mockReset().mockImplementation(async () => new Blob(['z']));
});
afterEach(() => vi.useRealTimers());

describe('bestEffortCompressPublish', () => {
  it('compresses every file and keeps order', async () => {
    const files = [fileOf('a.jpg'), fileOf('b.jpg')];
    const result = await bestEffortCompressPublish(files);
    expect(result.map((f) => f.type)).toEqual(['image/webp', 'image/webp']);
    expect(result.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
  });

  it('falls back to the original file when its compression fails', async () => {
    compressImageForPublish.mockImplementation(async (f: File) => {
      if (f.name === 'bad.jpg') throw new Error('not an image');
      return compressed(f.name);
    });
    const files = [fileOf('ok.jpg'), fileOf('bad.jpg')];
    const result = await bestEffortCompressPublish(files);
    expect(result[0].type).toBe('image/webp');
    expect(result[1]).toBe(files[1]);
  });

  it('returns the originals when the whole batch exceeds the 5s cap', async () => {
    vi.useFakeTimers();
    compressImageForPublish.mockImplementation(() => new Promise<File>(() => undefined));
    const files = [fileOf('a.jpg')];
    const promise = bestEffortCompressPublish(files);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toBe(files);
  });

  it('handles an empty selection', async () => {
    await expect(bestEffortCompressPublish([])).resolves.toEqual([]);
  });
});

describe('bestEffortCompressPreviews', () => {
  it('compresses at most the first four images', async () => {
    const files = Array.from({ length: 7 }, (_, i) => fileOf(`p${i}.jpg`));
    const result = await bestEffortCompressPreviews(files);
    expect(compressImageForOffline).toHaveBeenCalledTimes(4);
    expect(result.map((r) => r.name)).toEqual(['p0.jpg', 'p1.jpg', 'p2.jpg', 'p3.jpg']);
  });

  it('drops failed previews but keeps the rest', async () => {
    compressImageForOffline
      .mockResolvedValueOnce(new Blob(['1']))
      .mockRejectedValueOnce(new Error('canvas missing'))
      .mockResolvedValueOnce(new Blob(['3']));
    const result = await bestEffortCompressPreviews([fileOf('1.jpg'), fileOf('2.jpg'), fileOf('3.jpg')]);
    expect(result.map((r) => r.name)).toEqual(['1.jpg', '3.jpg']);
  });

  it('returns no previews when compression exceeds the 5s cap', async () => {
    vi.useFakeTimers();
    compressImageForOffline.mockImplementation(() => new Promise<Blob>(() => undefined));
    const promise = bestEffortCompressPreviews([fileOf('a.jpg')]);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toEqual([]);
  });
});
