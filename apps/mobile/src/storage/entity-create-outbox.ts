import * as SQLite from 'expo-sqlite';
import { ApiError, apiRequest } from '@/api/client';
import { uploadMobileImagesDirect, type MobileImageAsset } from '@/features/media/direct-upload.api';
import { dropUploadedImagesOnIntentError, forgetUploadedImages, uploadImagesOnce } from '@/features/media/upload-once';
import { mobileOutboxLeaseDurationMs, startMobileOutboxLeaseHeartbeat } from './lease-heartbeat';
import { openEncryptedDatabaseAsync } from '@/storage/encrypted-database';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type OfflineCreateKind = 'create-product' | 'create-service' | 'create-sale';
export type OfflineCreatePayload = Record<string, unknown>;

export type OfflineCreateItem = {
  id: string;
  ownerId: string;
  operation: OfflineCreateKind;
  payload: OfflineCreatePayload;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: number;
  state: string;
};

type Row = {
  id: string;
  owner_id: string;
  operation: OfflineCreateKind;
  payload_json: string;
  created_at: number;
  attempts: number;
  last_error: string | null;
  next_attempt_at: number;
  state: string;
  lease_until: number;
  lease_owner: string | null;
};

export type OfflineSyncOutcome = 'synced' | 'nothing-due' | 'retry-scheduled' | 'login-required';

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const DATABASE_NAME = 'marketplat-public-cache.db';
const MAX_PENDING = 50;
const MAX_ATTEMPTS = 8;
const LEASE_RECOVERY_DELAY_MS = 5_000;
const PAYLOAD_MAX_CHARS = 100_000;

// Broader credential detection — matches mutation-outbox.ts's CREDENTIAL_KEY
// so both queues reject the same sensitive keys consistently.
const CREDENTIAL_KEY = /^(?:access[_-]?token|refresh[_-]?token|authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|client[_-]?secret|api[_-]?key|csrf[_-]?token|session[_-]?token|jwt|bearer)$/i;

// ─────────────────────────────────────────────────────────────────────────────
// Database bootstrap
// ─────────────────────────────────────────────────────────────────────────────

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
const activeSyncByOwner = new Map<string, Promise<OfflineSyncOutcome>>();

async function database(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = openEncryptedDatabaseAsync(DATABASE_NAME)
      .then(async (db) => {
        await db.execAsync(`
          CREATE TABLE IF NOT EXISTS entity_create_outbox (
            id TEXT PRIMARY KEY NOT NULL,
            owner_id TEXT NOT NULL,
            operation TEXT NOT NULL CHECK(operation IN ('create-product','create-service','create-sale')),
            payload_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            next_attempt_at INTEGER NOT NULL DEFAULT 0,
            state TEXT NOT NULL DEFAULT 'pending',
            lease_until INTEGER NOT NULL DEFAULT 0,
            lease_owner TEXT
          );
          CREATE INDEX IF NOT EXISTS entity_create_outbox_owner_created_idx
            ON entity_create_outbox(owner_id, created_at);

          CREATE TABLE IF NOT EXISTS offline_creation_reference_cache (
            cache_key TEXT PRIMARY KEY NOT NULL,
            payload_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );
        `);
        const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(entity_create_outbox)');
        if (!columns.some((column) => column.name === 'lease_owner')) {
          await db.execAsync('ALTER TABLE entity_create_outbox ADD COLUMN lease_owner TEXT');
        }
        // Recover expired processing leases on startup. A still-valid lease belongs
        // to a worker that may be waiting for a server response.
        await db.runAsync(
          "UPDATE entity_create_outbox SET state='pending', lease_until=0, lease_owner=NULL, next_attempt_at=MAX(next_attempt_at, ?) WHERE state='processing' AND lease_until <= ?",
          Date.now() + LEASE_RECOVERY_DELAY_MS,
          Date.now(),
        );
        await db.runAsync(
          "UPDATE entity_create_outbox SET state='failed', lease_until=0, lease_owner=NULL WHERE state='pending' AND attempts >= ?",
          MAX_ATTEMPTS,
        );
        return db;
      })
      .catch((error) => {
        dbPromise = null;
        throw error;
      });
  }
  return dbPromise;
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────────────────────────────────────

function hasCredentialField(payload: Record<string, unknown>): boolean {
  return Object.keys(payload).some((key) => CREDENTIAL_KEY.test(key));
}

function validate(kind: OfflineCreateKind, payload: unknown): asserts payload is OfflineCreatePayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('بيانات الإضافة المحفوظة غير صالحة.');
  }
  const p = payload as Record<string, unknown>;

  if (hasCredentialField(p)) {
    throw new Error('لا يمكن حفظ بيانات اعتماد ضمن طابور الإضافة.');
  }

  if (kind === 'create-product') {
    if (
      typeof p.categoryId !== 'string' || !p.categoryId ||
      typeof p.name !== 'string' || p.name.trim().length < 2 ||
      typeof p.description !== 'string' || p.description.trim().length < 10 ||
      typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price <= 0
    ) {
      throw new Error('بيانات المنتج غير مكتملة.');
    }
  }

  if (kind === 'create-service') {
    if (
      typeof p.categoryId !== 'string' || !p.categoryId ||
      typeof p.title !== 'string' || p.title.trim().length < 3 ||
      typeof p.description !== 'string' || p.description.trim().length < 10 ||
      !['FIXED', 'STARTING_FROM', 'NEGOTIABLE'].includes(String(p.pricingType)) ||
      !['AT_CUSTOMER', 'AT_PROVIDER', 'REMOTE'].includes(String(p.serviceLocation))
    ) {
      throw new Error('بيانات الخدمة غير مكتملة.');
    }
  }

  if (kind === 'create-sale') {
    if (
      typeof p.entityTitle !== 'string' || !p.entityTitle.trim() ||
      typeof p.buyerName !== 'string' || !p.buyerName.trim() ||
      typeof p.quantity !== 'number' || !Number.isInteger(p.quantity) || p.quantity < 1 ||
      typeof p.unitPrice !== 'number' || !Number.isFinite(p.unitPrice) || p.unitPrice < 0 ||
      !['FREE', 'PRODUCT', 'AD', 'SERVICE'].includes(String(p.entityType))
    ) {
      throw new Error('بيانات البيع غير مكتملة.');
    }

    if (p.manualItems !== undefined) {
      const items = p.manualItems;
      const itemsValid =
        Array.isArray(items) &&
        items.length >= 2 &&
        items.length <= 200 &&
        items.every((item) => {
          if (!item || typeof item !== 'object') return false;
          const i = item as { title?: unknown; quantity?: unknown; unitPrice?: unknown };
          if (typeof i.title !== 'string' || !i.title.trim()) return false;
          if (typeof i.quantity !== 'number' || !Number.isInteger(i.quantity) || i.quantity < 1) return false;
          if (typeof i.unitPrice !== 'number' || !Number.isFinite(i.unitPrice) || i.unitPrice < 0) return false;
          return true;
        });
      if (!itemsValid) {
        throw new Error('بنود الفاتورة المتعددة غير صالحة.');
      }
    }
  }

  if (kind !== 'create-sale') {
    const images = p.images;
    const imagesValid =
      Array.isArray(images) &&
      images.length >= 1 &&
      images.length <= 10 &&
      images.every((image) => {
        if (!image || typeof image !== 'object') return false;
        const i = image as { uri?: unknown; fileName?: unknown; mimeType?: unknown };
        return typeof i.uri === 'string'
          && typeof i.fileName === 'string'
          && typeof i.mimeType === 'string';
      });
    if (!imagesValid) {
      throw new Error('يجب حفظ صورة واحدة على الأقل مع المنتج أو الخدمة.');
    }
  }

  if (JSON.stringify(payload).length > PAYLOAD_MAX_CHARS) {
    throw new Error('حجم بيانات الإضافة يتجاوز الحد المسموح.');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Queue operations
// ─────────────────────────────────────────────────────────────────────────────

export async function enqueueOfflineCreate(
  ownerId: string,
  id: string,
  operation: OfflineCreateKind,
  payload: OfflineCreatePayload,
): Promise<void> {
  if (
    !ownerId.trim() ||
    ownerId.length > 160 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(id)
  ) {
    throw new Error('تعذر تحديد الحساب أو معرّف العملية.');
  }
  validate(operation, payload);

  const db = await database();
  await db.withExclusiveTransactionAsync(async (tx) => {
    const count = await tx.getFirstAsync<{ count: number }>(
      "SELECT COUNT(*) AS count FROM entity_create_outbox WHERE owner_id = ? AND state IN ('pending','processing')",
      ownerId,
    );
    if ((count?.count ?? 0) >= MAX_PENDING) {
      throw new Error('طابور الإضافات ممتلئ؛ اتصل بالإنترنت للمزامنة أولًا.');
    }
    await tx.runAsync(
      "INSERT INTO entity_create_outbox (id, owner_id, operation, payload_json, created_at, attempts, last_error, next_attempt_at, state, lease_until) VALUES (?, ?, ?, ?, ?, 0, NULL, 0, 'pending', 0)",
      id,
      ownerId,
      operation,
      JSON.stringify(payload),
      Date.now(),
    );
  });
}

export async function listOfflineCreates(ownerId?: string | null): Promise<OfflineCreateItem[]> {
  if (!ownerId?.trim()) return [];
  const db = await database();
  const rows = await db.getAllAsync<Row>(
    'SELECT * FROM entity_create_outbox WHERE owner_id = ? ORDER BY created_at ASC LIMIT ?',
    ownerId,
    MAX_PENDING,
  );
  return rows.map((row) => {
    let payload: OfflineCreatePayload = {};
    try {
      const parsed: unknown = JSON.parse(row.payload_json);
      validate(row.operation, parsed);
      payload = parsed;
    } catch {
      payload = {};
    }
    return {
      id: row.id,
      ownerId: row.owner_id,
      operation: row.operation,
      payload,
      createdAt: row.created_at,
      attempts: row.attempts,
      lastError: row.last_error,
      nextAttemptAt: row.next_attempt_at,
      state: row.state,
    };
  });
}

export async function isOfflineCreateImageReferenced(uri: string): Promise<boolean> {
  if (!uri.startsWith('file://')) return false;
  const db = await database();
  const rows = await db.getAllAsync<{ payload_json: string }>(
    'SELECT payload_json FROM entity_create_outbox',
  );
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload_json) as { images?: Array<{ uri?: string }> };
      if (Array.isArray(payload.images) && payload.images.some((image) => image?.uri === uri)) {
        return true;
      }
    } catch {
      // Malformed retained row is not proof the image is unused — keep it.
      return true;
    }
  }
  return false;
}

export async function discardOfflineCreate(id: string, ownerId?: string | null): Promise<boolean> {
  if (!id.trim() || !ownerId?.trim()) return false;
  const db = await database();
  const result = await db.runAsync(
    "DELETE FROM entity_create_outbox WHERE id = ? AND owner_id = ? AND state IN ('pending','failed')",
    id,
    ownerId,
  );
  return result.changes === 1;
}

export async function retryOfflineCreate(id: string, ownerId?: string | null): Promise<boolean> {
  if (!id.trim() || !ownerId?.trim()) return false;
  const db = await database();
  const result = await db.runAsync(
    "UPDATE entity_create_outbox SET attempts=0, last_error=NULL, next_attempt_at=0, state='pending', lease_until=0, lease_owner=NULL WHERE id=? AND owner_id=? AND state IN ('pending','failed') AND attempts >= ?",
    id,
    ownerId,
    MAX_ATTEMPTS,
  );
  return result.changes === 1;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reference-data cache (used by offline forms to remember category lists, etc.)
// ─────────────────────────────────────────────────────────────────────────────

export async function cacheOfflineCreationReferenceData(key: string, value: unknown): Promise<void> {
  if (!/^[a-z0-9-]{2,80}$/.test(key)) return;
  const json = JSON.stringify(value);
  if (json.length > 200_000) return;
  const db = await database();
  await db.runAsync(
    'INSERT INTO offline_creation_reference_cache (cache_key, payload_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at',
    key,
    json,
    Date.now(),
  );
}

export async function readOfflineCreationReferenceData<T>(key: string): Promise<T | null> {
  const db = await database();
  const row = await db.getFirstAsync<{ payload_json: string }>(
    'SELECT payload_json FROM offline_creation_reference_cache WHERE cache_key = ?',
    key,
  );
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as T;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sync worker
// ─────────────────────────────────────────────────────────────────────────────

function endpointForKind(kind: OfflineCreateKind): string {
  switch (kind) {
    case 'create-product': return '/api/v1/products';
    case 'create-service': return '/api/v1/service-listings';
    case 'create-sale': return '/api/v1/sales';
  }
}

export async function syncNextOfflineCreate(input: {
  isOnline: boolean;
  token?: string | null;
  ownerId?: string | null;
  csrfToken?: string | null;
}): Promise<OfflineSyncOutcome> {
  const key = input.ownerId?.trim() || '__missing_owner__';
  const existing = activeSyncByOwner.get(key);
  if (existing) return existing;

  const work = (async (): Promise<OfflineSyncOutcome> => {
    if (!input.isOnline) return 'nothing-due';
    if (!input.token?.trim() || !input.ownerId?.trim()) return 'login-required';

    const db = await database();
    const now = Date.now();

    // Recover expired processing leases before selecting the FIFO head.
    await db.runAsync(
      "UPDATE entity_create_outbox SET state='pending', lease_until=0, lease_owner=NULL, next_attempt_at=MAX(next_attempt_at, ?) WHERE state='processing' AND lease_until <= ?",
      now + LEASE_RECOVERY_DELAY_MS,
      now,
    );

    // Rows exhausted by older app versions may still be marked pending.
    // Convert them to terminal failures so they cannot block the FIFO head.
    await db.runAsync(
      "UPDATE entity_create_outbox SET state='failed', lease_until=0 WHERE owner_id=? AND state='pending' AND attempts >= ?",
      input.ownerId,
      MAX_ATTEMPTS,
    );

    // Failed rows are terminal and must not block unrelated queued creates.
    // Preserve FIFO ordering among pending/processing operations.
    const head = await db.getFirstAsync<Row>(
      "SELECT * FROM entity_create_outbox WHERE owner_id = ? AND state IN ('pending','processing') ORDER BY created_at ASC LIMIT 1",
      input.ownerId,
    );
    if (
      !head ||
      head.next_attempt_at > now ||
      head.attempts >= MAX_ATTEMPTS ||
      head.state === 'processing'
    ) {
      return 'nothing-due';
    }

    const leaseOwner = `create-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const claimed = await db.runAsync(
      "UPDATE entity_create_outbox SET state='processing', lease_until=?, lease_owner=? WHERE id=? AND owner_id=? AND state='pending' AND next_attempt_at <= ?",
      now + mobileOutboxLeaseDurationMs(),
      leaseOwner,
      head.id,
      input.ownerId,
      now,
    );
    if (claimed.changes !== 1) return 'nothing-due';
    const leaseHeartbeat = startMobileOutboxLeaseHeartbeat(db, 'entity_create_outbox', head.id, input.ownerId, leaseOwner);

    let uploadKey: string | undefined;
    try {
      const parsed: unknown = JSON.parse(head.payload_json);
      validate(head.operation, parsed);

      const headers: Record<string, string> = { 'X-Offline-Op-Id': head.id };
      if (input.csrfToken) headers['X-CSRF-Token'] = input.csrfToken;

      const createPayload: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
      const rawImages = Array.isArray(createPayload.images) ? createPayload.images : [];
      delete createPayload.images;
      if (rawImages.length > 0) {
        const assets = rawImages.map((value): MobileImageAsset => {
          if (!value || typeof value !== 'object') throw new Error('صورة الإضافة غير صالحة.');
          const image = value as Record<string, unknown>;
          if (typeof image.uri !== 'string' || typeof image.fileName !== 'string' || typeof image.mimeType !== 'string') {
            throw new Error('بيانات صورة الإضافة غير مكتملة.');
          }
          return {
            uri: image.uri,
            fileName: image.fileName,
            mimeType: image.mimeType,
            ...(typeof image.fileSize === 'number' ? { fileSize: image.fileSize } : {}),
          };
        });
        const purpose = head.operation === 'create-product' ? 'products' : 'service-listings';
        uploadKey = `${purpose}:${head.id}`;
        const uploadToken = input.token;
        createPayload.directImagePublicIds = await uploadImagesOnce(uploadKey, assets, () => uploadMobileImagesDirect(
          assets,
          purpose,
          uploadToken,
          input.csrfToken,
          leaseHeartbeat.signal,
        ));
      }

      const response = await apiRequest<{ success: boolean; message?: string; data?: unknown }>(
        endpointForKind(head.operation),
        {
          method: 'POST',
          token: input.token,
          cacheOwnerId: input.ownerId,
          headers,
          body: JSON.stringify(createPayload),
          signal: leaseHeartbeat.signal,
        },
      );
      if (!response || response.success !== true || response.data === undefined) {
        throw new Error(response?.message || 'لم يؤكد الخادم إنشاء السجل.');
      }
      forgetUploadedImages(uploadKey);

      if (leaseHeartbeat.isLost()) return 'retry-scheduled';
      await db.runAsync(
        "DELETE FROM entity_create_outbox WHERE id = ? AND owner_id = ? AND state = 'processing' AND lease_owner = ?",
        head.id,
        input.ownerId,
        leaseOwner,
      );
      return 'synced';
    } catch (error) {
      dropUploadedImagesOnIntentError(uploadKey, error);
      if (leaseHeartbeat.isLost()) return 'retry-scheduled';
      const apiStatus = error instanceof ApiError ? error.status : undefined;
      const responseStatus = error && typeof error === 'object' && 'status' in error &&
        typeof (error as { status?: unknown }).status === 'number'
        ? (error as { status: number }).status
        : undefined;
      const status = apiStatus ?? responseStatus;
      // Match the other mutation outboxes: 401/403 require the authenticated
      // session to be restored (403 can be a stale CSRF-cookie/header pair after
      // refresh). Never mark an offline create as permanently failed on these
      // statuses; keep it pending for the next authenticated sync cycle.
      const isLoginRequired = apiStatus === 401 || apiStatus === 403;
      // Direct Cloudinary uploads use fetch(), so transport failures can be
      // native TypeErrors rather than ApiErrors. Treat those as retryable; a
      // weak/offline connection must never permanently fail an otherwise valid
      // queued create on its first interrupted upload.
      const errorMessage = error instanceof Error ? error.message : String(error ?? '');
      const retryableTransportFailure = error instanceof TypeError ||
        /network|fetch|timeout|timed out|offline|connection|socket|aborted|cancelled|انتهت مهلة|تعذر الاتصال|انقطع الاتصال|تم إلغاء/i.test(errorMessage);
      const isPermanent = status !== undefined
        ? status >= 400 && status < 500 && ![401, 403, 408, 425, 429].includes(status)
        : error instanceof ApiError
          ? false
          : !retryableTransportFailure;
      const attempts = isPermanent ? MAX_ATTEMPTS : isLoginRequired ? head.attempts : head.attempts + 1;
      const delay = isLoginRequired ? 0 : Math.min(60 * 60_000, 5_000 * 2 ** Math.min(Math.max(0, attempts - 1), 10));
      const message = (error instanceof Error ? error.message : 'تعذرت المزامنة.').slice(0, 500);
      await db.runAsync(
        "UPDATE entity_create_outbox SET state=?, attempts=?, last_error=?, next_attempt_at=?, lease_until=0, lease_owner=NULL WHERE id=? AND owner_id=? AND state='processing' AND lease_owner=?",
        isPermanent ? 'failed' : 'pending',
        attempts,
        message,
        Date.now() + delay,
        head.id,
        input.ownerId,
        leaseOwner,
      );
      return isLoginRequired ? 'login-required' : 'retry-scheduled';
    } finally {
      leaseHeartbeat.stop();
    }
  })();

  activeSyncByOwner.set(key, work);
  void work
    .finally(() => {
      if (activeSyncByOwner.get(key) === work) activeSyncByOwner.delete(key);
    })
    .catch(() => {
      // Prevent an unhandled rejection from the cleanup promise.
    });
  return work;
}
