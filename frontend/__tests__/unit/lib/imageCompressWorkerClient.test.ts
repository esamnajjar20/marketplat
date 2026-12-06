/**
 * __tests__/unit/lib/imageCompressWorkerClient.test.ts
 * Worker-pool client: capability gates, success/error/timeout paths,
 * id matching, pool reuse and the 2-worker concurrency cap with waiters.
 * Module-level capability cache requires a fresh import per test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeWorker {
  static instances: FakeWorker[] = [];
  handlers = new Map<string, (e: { data: unknown }) => void>();
  posted: unknown[] = [];
  terminated = false;
  constructor(public url: string) {
    FakeWorker.instances.push(this);
  }
  addEventListener(type: string, fn: (e: { data: unknown }) => void) {
    this.handlers.set(type, fn);
  }
  removeEventListener(type: string, fn: (e: { data: unknown }) => void) {
    if (this.handlers.get(type) === fn) this.handlers.delete(type);
  }
  postMessage(msg: unknown) {
    this.posted.push(msg);
  }
  emit(data: unknown) {
    this.handlers.get('message')?.({ data });
  }
  terminate() {
    this.terminated = true;
  }
}

type Client = typeof import('@/lib/imageCompressWorkerClient');
const fresh = async (): Promise<Client> => {
  vi.resetModules();
  return import('@/lib/imageCompressWorkerClient');
};

// Let compressInWorker pass its `await acquire()` so the message listener is
// registered before the test emits a worker reply.
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const file = () => new File(['x'.repeat(100)], 'photo.jpg', { type: 'image/jpeg' });
const opts = { maxDim: 1024, quality: 0.8 };

beforeEach(() => {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('OffscreenCanvas', class {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('compressInWorker capability gates', () => {
  it('returns null when Worker is unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    const mod = await fresh();
    await expect(mod.compressInWorker(file(), opts)).resolves.toBeNull();
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it('returns null when OffscreenCanvas is unavailable', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined);
    const mod = await fresh();
    await expect(mod.compressInWorker(file(), opts)).resolves.toBeNull();
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it('returns null when the Worker constructor throws', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
    const mod = await fresh();
    await expect(mod.compressInWorker(file(), opts)).resolves.toBeNull();
  });
});

describe('compressInWorker messaging', () => {
  it('posts the compress command with the file and options', async () => {
    const mod = await fresh();
    const f = file();
    const promise = mod.compressInWorker(f, { ...opts, maxBytes: 50_000 });
    await flush();
    const worker = FakeWorker.instances[0];
    expect(worker.url).toBe('/imageCompressWorker.js');
    expect(worker.posted[0]).toMatchObject({
      type: 'compress', id: 1, file: f, maxDim: 1024, quality: 0.8, maxBytes: 50_000,
    });
    worker.emit({ id: 1, buffer: new Uint8Array([1, 2, 3]).buffer, size: 3, mimeType: 'image/webp' });
    await promise;
  });

  it('resolves with a typed Blob and the reported size', async () => {
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([9, 8, 7, 6]).buffer, size: 4, mimeType: 'image/webp' });
    const result = await promise;
    expect(result).not.toBeNull();
    expect(result!.blob.type).toBe('image/webp');
    expect(result!.size).toBe(4);
    expect(result!.blob.size).toBe(4);
  });

  it('defaults the mime type to image/jpeg', async () => {
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([1]).buffer, size: 1 });
    const result = await promise;
    expect(result!.blob.type).toBe('image/jpeg');
  });

  it('returns null when the worker reports an error', async () => {
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, error: 'unsupported' });
    await expect(promise).resolves.toBeNull();
  });

  it('returns null when the worker answers without a buffer', async () => {
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, size: 0 });
    await expect(promise).resolves.toBeNull();
  });

  it('ignores messages for other ids and resolves on its own id', async () => {
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await flush();
    const worker = FakeWorker.instances[0];
    worker.emit({ id: 999, buffer: new Uint8Array([5]).buffer, size: 1 });
    worker.emit({ buffer: new Uint8Array([5]).buffer, size: 1 });
    worker.emit({ id: 1, buffer: new Uint8Array([5]).buffer, size: 1 });
    const result = await promise;
    expect(result).not.toBeNull();
  });

  it('assigns incrementing ids across calls', async () => {
    const mod = await fresh();
    const p1 = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([1]).buffer, size: 1 });
    await p1;
    const p2 = mod.compressInWorker(file(), opts);
    await flush();
    expect((FakeWorker.instances[0].posted[1] as { id: number }).id).toBe(2);
    FakeWorker.instances[0].emit({ id: 2, buffer: new Uint8Array([1]).buffer, size: 1 });
    await p2;
  });

  it('returns null after the 30s timeout', async () => {
    vi.useFakeTimers();
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(promise).resolves.toBeNull();
  });

  it('a late answer after timeout does not throw and stays null', async () => {
    vi.useFakeTimers();
    const mod = await fresh();
    const promise = mod.compressInWorker(file(), opts);
    await vi.advanceTimersByTimeAsync(31_000);
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([1]).buffer, size: 1 });
    await expect(promise).resolves.toBeNull();
  });

  it('returns null when postMessage throws', async () => {
    const mod = await fresh();
    const workerProto = FakeWorker.prototype;
    const original = workerProto.postMessage;
    workerProto.postMessage = function () { throw new Error('clone failed'); };
    const promise = mod.compressInWorker(file(), opts);
    await expect(promise).resolves.toBeNull();
    workerProto.postMessage = original;
  });
});

describe('compressInWorker pooling', () => {
  it('reuses a released worker for the next call', async () => {
    const mod = await fresh();
    const p1 = mod.compressInWorker(file(), opts);
    await flush();
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([1]).buffer, size: 1 });
    await p1;
    const p2 = mod.compressInWorker(file(), opts);
    await flush();
    expect(FakeWorker.instances).toHaveLength(1);
    FakeWorker.instances[0].emit({ id: 2, buffer: new Uint8Array([1]).buffer, size: 1 });
    await p2;
  });

  it('caps the pool at 2 workers and queues the third caller until a release', async () => {
    const mod = await fresh();
    const p1 = mod.compressInWorker(file(), opts);
    const p2 = mod.compressInWorker(file(), opts);
    const p3 = mod.compressInWorker(file(), opts);
    await flush();
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0].posted).toHaveLength(1);
    expect(FakeWorker.instances[1].posted).toHaveLength(1);
    // Release worker 1: the queued third call must reuse it, not spawn.
    FakeWorker.instances[0].emit({ id: 1, buffer: new Uint8Array([1]).buffer, size: 1 });
    await p1;
    await flush();
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0].posted).toHaveLength(2);
    FakeWorker.instances[0].emit({ id: 3, buffer: new Uint8Array([1]).buffer, size: 1 });
    FakeWorker.instances[1].emit({ id: 2, buffer: new Uint8Array([1]).buffer, size: 1 });
    await expect(p3).resolves.not.toBeNull();
    await expect(p2).resolves.not.toBeNull();
  });
});
