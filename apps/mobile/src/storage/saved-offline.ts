import { openEncryptedDatabaseAsync } from '@/storage/encrypted-database';
import { cachePublicImages, filterAvailablePublicImageUris, prunePublicImageCache } from '@/storage/public-image-cache';

export type SavedOfflineKind = 'ad' | 'product' | 'store';
export type SavedOfflineItem = {
  id: string;
  kind: SavedOfflineKind;
  title: string;
  payload: Record<string, unknown>;
  savedAt: number;
};

type SavedOfflineRow = { id: string; kind: SavedOfflineKind; title: string; payload_json: string; saved_at: number };

const LEGACY_OWNER = '__legacy__';
export const GUEST_OWNER = 'guest';
/** Owner key for the saved-offline list: one list per signed-in account, one for guests. */
export function savedOfflineOwner(userId: string | number | null | undefined): string {
  return userId == null || String(userId).trim() === '' ? GUEST_OWNER : String(userId);
}

let schemaReady = false;

async function ensureTable() {
  const db = await openEncryptedDatabaseAsync();
  if (!schemaReady) {
    const existing = await db.getAllAsync<{ name: string }>("PRAGMA table_info('saved_offline_resources')");
    if (existing.length > 0 && !existing.some((c) => c.name === 'owner_id')) {
      // Older builds shared one list across accounts. Keep those rows under a legacy owner;
      // the first account that opens the list on this device claims them (see claimLegacy).
      await db.execAsync(`BEGIN;
        ALTER TABLE saved_offline_resources RENAME TO saved_offline_resources_legacy;
        CREATE TABLE saved_offline_resources (
          owner_id TEXT NOT NULL,
          id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('ad','product','store')),
          title TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          saved_at INTEGER NOT NULL,
          PRIMARY KEY (owner_id, kind, id)
        );
        INSERT INTO saved_offline_resources (owner_id, id, kind, title, payload_json, saved_at)
          SELECT '${LEGACY_OWNER}', id, kind, title, payload_json, saved_at FROM saved_offline_resources_legacy;
        DROP TABLE saved_offline_resources_legacy;
        COMMIT;`);
    } else if (existing.length === 0) {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS saved_offline_resources (
        owner_id TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('ad','product','store')),
        title TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        saved_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, kind, id)
      );`);
    }
    await db.execAsync('CREATE INDEX IF NOT EXISTS saved_offline_resources_owner_saved_at_idx ON saved_offline_resources(owner_id, saved_at DESC);');
    schemaReady = true;
  }
  return db;
}

/** The first real account to open the list on this device inherits rows saved before per-account lists existed. */
async function claimLegacy(db: Awaited<ReturnType<typeof ensureTable>>, owner: string) {
  if (owner === GUEST_OWNER || owner === LEGACY_OWNER) return;
  await db.runAsync('UPDATE OR IGNORE saved_offline_resources SET owner_id = ? WHERE owner_id = ?', owner, LEGACY_OWNER);
  await db.runAsync('DELETE FROM saved_offline_resources WHERE owner_id = ?', LEGACY_OWNER);
}

/** Explicit user bookmarks are stored separately from the public response cache. */
export type SaveOfflineResult = { requestedImages: number; cachedImages: number };

export async function saveOfflineResource(owner: string, input: { id: string; kind: SavedOfflineKind; title: string; payload: Record<string, unknown> }): Promise<SaveOfflineResult> {
  if (!input.id.trim() || !input.title.trim()) throw new Error('تعذر حفظ محتوى غير مكتمل.');
  const rawImages = input.payload.images;
  let payload = input.payload;
  let requestedImages = 0;
  let cachedImages = 0;
  if (Array.isArray(rawImages)) {
    const allImageUris = rawImages.filter((uri): uri is string => typeof uri === 'string');
    requestedImages = allImageUris.length;
    const requested = allImageUris.slice(0, 8);
    if (requested.length) {
      // Download first, prune against existing durable references, then retain only
      // app-owned files that survived the storage budget. Remote URLs are not offline assets.
      const downloaded = await cachePublicImages(requested).catch(() => []);
      await prunePublicImageCache();
      const localImages = await filterAvailablePublicImageUris(downloaded);
      cachedImages = localImages.length;
      payload = { ...payload, images: localImages };
    }
  }
  const db = await ensureTable();
  await claimLegacy(db, owner);
  const serialized = JSON.stringify(payload);
  if (serialized.length > 480_000) throw new Error('حجم المحتوى أكبر من الحد المسموح للحفظ دون اتصال.');
  await db.runAsync(
    `INSERT INTO saved_offline_resources (owner_id, id, kind, title, payload_json, saved_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_id, kind, id) DO UPDATE SET title=excluded.title, payload_json=excluded.payload_json, saved_at=excluded.saved_at`,
    owner, input.id, input.kind, input.title.trim(), serialized, Date.now(),
  );
  // Now image references are durable and the pruner can safely protect them.
  await prunePublicImageCache();
  return { requestedImages, cachedImages };
}

export async function listSavedOfflineResources(owner: string): Promise<SavedOfflineItem[]> {
  const db = await ensureTable();
  await claimLegacy(db, owner);
  const rows = await db.getAllAsync<SavedOfflineRow>('SELECT id, kind, title, payload_json, saved_at FROM saved_offline_resources WHERE owner_id = ? ORDER BY saved_at DESC LIMIT 200', owner);
  return rows.flatMap((row) => {
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      return [{ id: row.id, kind: row.kind, title: row.title, payload, savedAt: row.saved_at }];
    } catch { return []; }
  });
}

export async function removeSavedOfflineResource(owner: string, kind: SavedOfflineKind, id: string): Promise<void> {
  const db = await ensureTable();
  await db.runAsync('DELETE FROM saved_offline_resources WHERE owner_id = ? AND kind = ? AND id = ?', owner, kind, id);
  // الصور المنزّلة لم يعد يحميها مرجع محفوظ؛ نُفرغ مساحتها بدل تركها يتيمة.
  await prunePublicImageCache().catch(() => undefined);
}

export async function isSavedOfflineResource(owner: string, kind: SavedOfflineKind, id: string): Promise<boolean> {
  const db = await ensureTable();
  const row = await db.getFirstAsync<{ id: string }>('SELECT id FROM saved_offline_resources WHERE owner_id = ? AND kind = ? AND id = ? LIMIT 1', owner, kind, id);
  return !!row;
}
