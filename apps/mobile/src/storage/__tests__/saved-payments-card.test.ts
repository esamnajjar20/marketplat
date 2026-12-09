import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(async () => {
  const { createSqliteMock } = await import('./helpers/sqlite-mock');
  return createSqliteMock();
});

vi.mock('expo-sqlite', async () => await mock);
vi.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock('@/storage/encrypted-database', async () => ({
  openEncryptedDatabaseAsync: async () => (await mock).openDatabaseAsync('saved-payments-card.db'),
}));

async function load() {
  vi.resetModules();
  return await import('@/storage/saved-payments.store');
}

beforeEach(async () => {
  (await mock)._reset();
});

describe('saved net cards never keep a full card number', () => {
  it('stores only the last 4 digits when a card number is saved', async () => {
    const s = await load();
    await s.saveNetCard({ label: 'Visa', username: '4111 1111 1111 1234' }, 'u1');
    const [card] = await s.listSavedNetCards('u1');
    expect(card.username).toBe('••••1234');
  });

  it('also reduces the value on edit and keeps plain user names', async () => {
    const s = await load();
    await s.saveNetCard({ label: 'Shop', username: 'esam_shop' }, 'u1');
    const [card] = await s.listSavedNetCards('u1');
    expect(card.username).toBe('esam_shop');
    await s.updateSavedNetCard(card.id, 'u1', { label: 'Shop', username: '5500000000000004' });
    expect((await s.listSavedNetCards('u1'))[0].username).toBe('••••0004');
  });

  it('scrubs a full number that an older build already saved', async () => {
    const db = await (await mock).openDatabaseAsync('saved-payments-card.db');
    await db.execAsync(`CREATE TABLE mobile_saved_net_cards (
      id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, label TEXT NOT NULL, username TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO mobile_saved_net_cards VALUES ('c1','u1','Old','4242424242424242','2026-01-01');`);
    const s = await load();
    expect((await s.listSavedNetCards('u1'))[0].username).toBe('••••4242');
  });
});
