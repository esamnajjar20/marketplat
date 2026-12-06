/**
 * __tests__/unit/lib/warmingBroadcast.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Listener = (ev: MessageEvent) => void;

class FakeChannel {
  static instances: FakeChannel[] = [];
  listeners = new Set<Listener>();
  posted: unknown[] = [];
  closed = false;
  constructor(public name: string) {
    FakeChannel.instances.push(this);
  }
  postMessage(msg: unknown) {
    this.posted.push(msg);
    // deliver to every other open channel with the same name
    for (const other of FakeChannel.instances) {
      if (other !== this && other.name === this.name && !other.closed) {
        other.listeners.forEach((l) => l(new MessageEvent('message', { data: msg })));
      }
    }
  }
  addEventListener(_t: string, l: Listener) {
    this.listeners.add(l);
  }
  removeEventListener(_t: string, l: Listener) {
    this.listeners.delete(l);
  }
}

// The module caches its channel at first use; re-import per test group.
const load = async () => {
  vi.resetModules();
  return import('@/lib/warmingBroadcast');
};

describe('warmingBroadcast', () => {
  beforeEach(() => {
    FakeChannel.instances = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('degrades silently when BroadcastChannel is unavailable', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const mod = await load();
    expect(() => mod.broadcastProgress('core', { active: true })).not.toThrow();
    const unsub = mod.subscribeRemoteProgress(() => {});
    expect(() => unsub()).not.toThrow();
  });

  it('posts source, update and an origin timestamp', async () => {
    const mod = await load();
    mod.broadcastProgress('routes', { completed: 2 });
    const ch = FakeChannel.instances[0]!;
    expect(ch.name).toBe('marketplat-warming-progress');
    expect(ch.posted[0]).toMatchObject({ source: 'routes', update: { completed: 2 } });
    expect(typeof (ch.posted[0] as { at: number }).at).toBe('number');
  });

  it('delivers well-formed payloads to subscribers on other tabs', async () => {
    const sender = new FakeChannel('marketplat-warming-progress');
    FakeChannel.instances.push(sender);
    const mod = await load();
    const seen: unknown[] = [];
    mod.subscribeRemoteProgress((s, u) => seen.push([s, u]));

    sender.postMessage({ source: 'core', update: { active: true }, at: 1 });
    expect(seen).toEqual([['core', { active: true }]]);
  });

  it('ignores malformed messages', async () => {
    const sender = new FakeChannel('marketplat-warming-progress');
    const mod = await load();
    const seen: unknown[] = [];
    mod.subscribeRemoteProgress((s, u) => seen.push([s, u]));

    for (const bad of [null, 42, {}, { source: 1, update: {} }, { source: 'core' }]) {
      sender.postMessage(bad);
    }
    expect(seen).toEqual([]);
  });

  it('unsubscribe removes the listener', async () => {
    const sender = new FakeChannel('marketplat-warming-progress');
    const mod = await load();
    const seen: unknown[] = [];
    const unsub = mod.subscribeRemoteProgress((s, u) => seen.push([s, u]));
    unsub();
    sender.postMessage({ source: 'core', update: {}, at: 1 });
    expect(seen).toEqual([]);
  });

  it('survives a throwing BroadcastChannel constructor and postMessage', async () => {
    class BadChannel {
      constructor() {
        throw new Error('blocked');
      }
    }
    vi.stubGlobal('BroadcastChannel', BadChannel);
    let mod = await load();
    expect(() => mod.broadcastProgress('core', {})).not.toThrow();

    vi.resetModules();
    class ThrowPost extends FakeChannel {
      override postMessage(): never {
        throw new Error('quota');
      }
    }
    vi.stubGlobal('BroadcastChannel', ThrowPost);
    mod = await load();
    expect(() => mod.broadcastProgress('core', {})).not.toThrow();
  });
});
