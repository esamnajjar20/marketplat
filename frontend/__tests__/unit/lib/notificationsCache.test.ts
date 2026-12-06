import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notification } from '@/types/notification.types';

const h = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  authRaw: null as string | null,
}));

vi.mock('@/lib/localStore', () => ({
  localGet: vi.fn((k: string, fb: unknown) => (h.store.has(k) ? h.store.get(k) : fb)),
  localSet: vi.fn((k: string, v: unknown) => { h.store.set(k, v); return true; }),
  localRemove: vi.fn((k: string) => { h.store.delete(k); }),
}));
vi.mock('@/lib/browserStorage', () => ({
  safeStorageGet: vi.fn((k: string) => (k === 'marketplace-auth' ? h.authRaw : null)),
}));

import {
  saveNotificationsItemsCache,
  saveUnreadCountCache,
  getNotificationsCache,
  clearNotificationsCache,
} from '@/lib/notificationsCache';

const KEY = 'notifications-cache';
const notif = (id: string) => ({ id }) as unknown as Notification;
const setAuth = (id: string | null) => {
  h.authRaw = id ? JSON.stringify({ state: { user: { id } } }) : null;
};

beforeEach(() => {
  h.store.clear();
  setAuth('user-1');
});

describe('save + read', () => {
  it('returns null when nothing is cached', () => {
    expect(getNotificationsCache()).toBeNull();
  });

  it('round-trips items with unreadCount preserved across saves', () => {
    saveNotificationsItemsCache([notif('n1'), notif('n2')]);
    saveUnreadCountCache(7);
    const cache = getNotificationsCache();
    expect(cache).toMatchObject({ unreadCount: 7, userId: 'user-1' });
    expect(cache?.items).toHaveLength(2);
    expect(cache?.savedAt).toBeTruthy();
  });

  it('caps stored items at 30', () => {
    saveNotificationsItemsCache(Array.from({ length: 40 }, (_, i) => notif(`n${i}`)));
    expect(getNotificationsCache()?.items).toHaveLength(30);
  });

  it('returns null for caches older than 7 days', () => {
    h.store.set(KEY, {
      items: [notif('n1')],
      unreadCount: 1,
      savedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      userId: 'user-1',
    });
    expect(getNotificationsCache()).toBeNull();
  });

  it('returns null for unparseable savedAt', () => {
    h.store.set(KEY, { items: [], unreadCount: 0, savedAt: 'not-a-date', userId: 'user-1' });
    expect(getNotificationsCache()).toBeNull();
  });

  it('returns null when the cache belongs to another user', () => {
    saveNotificationsItemsCache([notif('n1')]);
    setAuth('user-2');
    expect(getNotificationsCache()).toBeNull();
  });

  it('accepts legacy caches without userId only when no user is signed in', () => {
    h.store.set(KEY, { items: [notif('n1')], unreadCount: 1, savedAt: new Date().toISOString() });
    setAuth(null);
    expect(getNotificationsCache()).not.toBeNull();
    setAuth('user-1');
    expect(getNotificationsCache()).toBeNull();
  });

  it('treats corrupt auth storage as no user', () => {
    h.authRaw = '{broken';
    h.store.set(KEY, { items: [], unreadCount: 0, savedAt: new Date().toISOString() });
    expect(getNotificationsCache()).not.toBeNull();
  });
});

describe('clearNotificationsCache', () => {
  it('removes the cache so reads return null', () => {
    saveNotificationsItemsCache([notif('n1')]);
    clearNotificationsCache();
    expect(getNotificationsCache()).toBeNull();
  });
});
