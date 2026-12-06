/**
 * __tests__/unit/lib/conversationMediaStore.test.ts
 * Conversation media cache. jsdom has no IndexedDB, so the IDB-backed paths
 * are exercised for their documented failure contract (reject / null), while
 * the fetch fallback chain, bounded reader, offline guard and in-flight
 * dedupe are covered with a mocked fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Message } from '@/types/conversation.types';

const isDeviceOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline }));

const fetchMock = vi.fn();

type Mod = typeof import('@/lib/conversationMediaStore');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/conversationMediaStore');
};

const blobResponse = (bytes: number[], type = 'image/jpeg', extraHeaders: Record<string, string> = {}) =>
  new Response(new Blob([new Uint8Array(bytes)], { type }), {
    status: 200,
    headers: { 'content-type': type, ...extraHeaders },
  });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  isDeviceOffline.mockReset().mockReturnValue(false);
});
afterEach(() => vi.unstubAllGlobals());

describe('IndexedDB-unavailable contract', () => {
  it('saveConversationMedia rejects when IndexedDB is unavailable', async () => {
    const mod = await fresh();
    await expect(mod.saveConversationMedia('u1', 'c1', [])).rejects.toThrow('IndexedDB unavailable');
  });

  it('getConversationMedia rejects when IndexedDB is unavailable', async () => {
    const mod = await fresh();
    await expect(mod.getConversationMedia('u1', 'c1')).rejects.toThrow('IndexedDB unavailable');
  });

  it('saveConversationMedia is a silent no-op for empty ids', async () => {
    const mod = await fresh();
    await expect(mod.saveConversationMedia('', 'c1', [])).resolves.toBeUndefined();
    await expect(mod.saveConversationMedia('u1', '', [])).resolves.toBeUndefined();
  });

  it('getConversationMedia returns [] for empty ids without touching IDB', async () => {
    const mod = await fresh();
    await expect(mod.getConversationMedia('', 'c1')).resolves.toEqual([]);
  });

  it('getConversationMediaBlob returns null instead of throwing', async () => {
    const mod = await fresh();
    await expect(mod.getConversationMediaBlob('u1', 'c1', 'm1', 'image')).resolves.toBeNull();
  });

  it('getConversationMediaBlob returns null for empty identifiers', async () => {
    const mod = await fresh();
    await expect(mod.getConversationMediaBlob('', 'c1', 'm1', 'image')).resolves.toBeNull();
    await expect(mod.getConversationMediaBlob('u1', '', 'm1', 'image')).resolves.toBeNull();
    await expect(mod.getConversationMediaBlob('u1', 'c1', '', 'image')).resolves.toBeNull();
  });

  it('clearConversationMediaStore rejects when IndexedDB is unavailable', async () => {
    const mod = await fresh();
    await expect(mod.clearConversationMediaStore()).rejects.toThrow('IndexedDB unavailable');
  });
});

describe('getOrCacheConversationMediaBlob fetch chain', () => {
  it('fetches res.cloudinary.com URLs directly with credentials omitted', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1, 2, 3]));
    const blob = await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://res.cloudinary.com/x/y.jpg');
    expect(blob).not.toBeNull();
    expect(blob!.type).toBe('image/jpeg');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://res.cloudinary.com/x/y.jpg');
    expect(init.credentials).toBe('omit');
  });

  it('falls back to the authenticated proxy when the direct fetch fails', async () => {
    const mod = await fresh();
    fetchMock
      .mockRejectedValueOnce(new TypeError('CORS'))
      .mockResolvedValueOnce(blobResponse([9, 9], 'audio/mpeg'));
    const blob = await mod.getOrCacheConversationMediaBlob('u1', 'conv 1', 'm 1', 'audio', 'https://res.cloudinary.com/x/a.mp3');
    expect(blob).not.toBeNull();
    expect(blob!.type).toBe('audio/mpeg');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [proxyUrl, proxyInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(proxyUrl).toBe('/api/v1/conversations/conv%201/messages/m%201/media/audio');
    expect(proxyInit.credentials).toBe('include');
  });

  it('goes straight to the proxy for non-cloudinary hosts', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([5], 'application/pdf'));
    const blob = await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'file', 'https://files.example.com/doc.pdf');
    expect(blob).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/v1/conversations/c1/messages/m1/media/file');
  });

  it('never fetches plain-http URLs directly', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([5]));
    await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'http://res.cloudinary.com/x/y.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/v1/conversations/');
  });

  it('returns null when both direct and proxy fetches fail', async () => {
    const mod = await fresh();
    fetchMock.mockRejectedValue(new TypeError('down'));
    await expect(
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://res.cloudinary.com/x/y.jpg'),
    ).resolves.toBeNull();
  });

  it('returns null when the proxy answers with an error status', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(new Response('no', { status: 404 }));
    await expect(
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/x.jpg'),
    ).resolves.toBeNull();
  });

  it('returns null without fetching when the device is offline', async () => {
    const mod = await fresh();
    isDeviceOffline.mockReturnValue(true);
    await expect(
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://res.cloudinary.com/x/y.jpg'),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns null without fetching when no remote URL is known', async () => {
    const mod = await fresh();
    await expect(mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', null)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares one network operation between concurrent callers for the same media key', async () => {
    const mod = await fresh();
    let release!: (r: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((r) => { release = r; }));
    const p1 = mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/x.jpg');
    const p2 = mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/x.jpg');
    await new Promise<void>((r) => setTimeout(r, 0));
    release(blobResponse([7, 7, 7]));
    const [b1, b2] = await Promise.all([p1, p2]);
    expect(b1).not.toBeNull();
    expect(b2).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not dedupe different media keys', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1]));
    await Promise.all([
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/a.jpg'),
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm2', 'image', 'https://cdn.other.test/b.jpg'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetches again after the first load settles', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1]));
    await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/a.jpg');
    await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/a.jpg');
    // No IDB to persist into: the second call must go to the network again.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('bounded blob reader', () => {
  it('refuses bodies whose content-length exceeds the 12MB cap and cancels the stream', async () => {
    const mod = await fresh();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start() { cancelled = false; },
      cancel() { cancelled = true; },
    });
    fetchMock.mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'content-length': String(13 * 1024 * 1024), 'content-type': 'image/jpeg' },
    }));
    const blob = await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/big.jpg');
    expect(blob).toBeNull();
    expect(cancelled).toBe(true);
  });

  it('returns null for an empty body', async () => {
    const mod = await fresh();
    const empty = new ReadableStream<Uint8Array>({ start(c) { c.close(); } });
    fetchMock.mockResolvedValue(new Response(empty, { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    await expect(
      mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'image', 'https://cdn.other.test/empty.jpg'),
    ).resolves.toBeNull();
  });

  it('strips charset parameters from the stored content type', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1, 2], 'text/plain; charset=utf-8'));
    const blob = await mod.getOrCacheConversationMediaBlob('u1', 'c1', 'm1', 'file', 'https://cdn.other.test/notes.txt');
    expect(blob!.type).toBe('text/plain');
  });
});

describe('cacheConversationMediaBlobs', () => {
  const msg = (id: string, fields: Partial<Message>): Message =>
    ({ id, ...fields }) as unknown as Message;

  it('collects image, audio and file candidates and fetches each via the proxy', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1]));
    await mod.cacheConversationMediaBlobs('u1', 'c1', [
      msg('m1', { imageUrl: 'https://cdn.other.test/i.jpg' }),
      msg('m2', { audioUrl: 'https://cdn.other.test/a.mp3' }),
      msg('m3', { fileUrl: 'https://cdn.other.test/f.pdf' }),
      msg('m4', {}),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toContain('/api/v1/conversations/c1/messages/m1/media/image');
    expect(urls).toContain('/api/v1/conversations/c1/messages/m2/media/audio');
    expect(urls).toContain('/api/v1/conversations/c1/messages/m3/media/file');
  });

  it('caps auto-caching at the newest 15 candidates', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(blobResponse([1]));
    const items = Array.from({ length: 20 }, (_, i) =>
      msg(`m${i}`, { imageUrl: `https://cdn.other.test/${i}.jpg` }));
    await mod.cacheConversationMediaBlobs('u1', 'c1', items);
    expect(fetchMock).toHaveBeenCalledTimes(15);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/m19/'))).toBe(true);
    expect(urls.some((u) => u.includes('/m0/'))).toBe(false);
  });

  it('swallows individual fetch failures and keeps going', async () => {
    const mod = await fresh();
    fetchMock
      .mockRejectedValueOnce(new TypeError('down'))
      .mockResolvedValue(blobResponse([1]));
    await expect(mod.cacheConversationMediaBlobs('u1', 'c1', [
      msg('m1', { imageUrl: 'https://cdn.other.test/a.jpg' }),
      msg('m2', { imageUrl: 'https://cdn.other.test/b.jpg' }),
    ])).resolves.toBeUndefined();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('does nothing for empty ids', async () => {
    const mod = await fresh();
    await mod.cacheConversationMediaBlobs('', 'c1', [msg('m1', { imageUrl: 'https://x.test/a.jpg' })]);
    await mod.cacheConversationMediaBlobs('u1', '', [msg('m1', { imageUrl: 'https://x.test/a.jpg' })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
