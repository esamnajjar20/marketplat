import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { openEncryptedDatabaseAsync } from '@/storage/encrypted-database';
import { secureRandomToken } from '@/lib/operation-id';

const DATABASE_NAME = 'marketplat-public-cache.db';
const MEDIA_DIRECTORY = `${FileSystem.documentDirectory ?? ''}marketplat-chat-media-outbox/`;
const MAX_PENDING_MEDIA = 30;
const MAX_ATTEMPTS = 8;
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const OP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export type ChatMediaKind = 'image' | 'audio' | 'file';
export type ChatMediaOutboxItem = { id: string; ownerId: string; conversationId: string; kind: ChatMediaKind; uri: string; fileName: string; mimeType: string; sizeBytes: number; replyToMessageId: string | null; operationId: string; createdAt: number; attempts: number; lastError: string | null };
type Row = { id: string; owner_id: string; conversation_id: string; kind: string; uri: string; file_name: string; mime_type: string; size_bytes: number; reply_to_message_id: string | null; operation_id: string; created_at: number; attempts: number; next_attempt_at: number; last_error: string | null };
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
async function database() {
  if (!dbPromise) dbPromise = openEncryptedDatabaseAsync(DATABASE_NAME).then(async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS chat_media_outbox (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, conversation_id TEXT NOT NULL, kind TEXT NOT NULL, uri TEXT NOT NULL, file_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, reply_to_message_id TEXT, operation_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0, last_error TEXT); CREATE INDEX IF NOT EXISTS chat_media_outbox_owner_created_idx ON chat_media_outbox(owner_id, created_at);`);
    // Upgrade previously encrypted local databases without discarding pending uploads.
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chat_media_outbox)');
    if (!columns.some((column) => column.name === 'reply_to_message_id')) {
      await db.execAsync('ALTER TABLE chat_media_outbox ADD COLUMN reply_to_message_id TEXT;');
    }
    return db;
  }).catch(error => { dbPromise = null; throw error; });
  return dbPromise;
}
function map(row: Row): ChatMediaOutboxItem { return { id: row.id, ownerId: row.owner_id, conversationId: row.conversation_id, kind: row.kind as ChatMediaKind, uri: row.uri, fileName: row.file_name, mimeType: row.mime_type, sizeBytes: row.size_bytes, replyToMessageId: row.reply_to_message_id ?? null, operationId: row.operation_id, createdAt: row.created_at, attempts: row.attempts, lastError: row.last_error }; }
function safeName(value: string): string { return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'attachment.bin'; }
function isOwnedMediaUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || !uri.startsWith(MEDIA_DIRECTORY)) return false;
  const fileName = uri.slice(MEDIA_DIRECTORY.length);
  return Boolean(fileName && fileName !== '.' && fileName !== '..' && /^[A-Za-z0-9._-]+$/.test(fileName));
}
export function createChatMediaOperationId(kind: ChatMediaKind): string { return `chat-${kind}:${Date.now()}:${secureRandomToken(8)}`; }
export async function enqueueChatMedia(input: { ownerId: string; conversationId: string; kind: ChatMediaKind; uri: string; fileName: string; mimeType: string; replyToMessageId?: string | null; operationId?: string }): Promise<ChatMediaOutboxItem> {
  if (!input.ownerId.trim() || !input.conversationId.trim()) throw new Error('يجب تحديد الحساب والمحادثة قبل حفظ المرفق.');
  if (!/^(file|content):\/\//i.test(input.uri)) throw new Error('تعذر حفظ المرفق؛ أعد اختياره من الجهاز.');
  if (!FileSystem.documentDirectory) throw new Error('مساحة الحفظ الدائم غير متاحة على الجهاز.');
  const source = await FileSystem.getInfoAsync(input.uri);
  const maxBytes = input.kind === 'image' ? 5 * 1024 * 1024 : input.kind === 'audio' ? 8 * 1024 * 1024 : MAX_MEDIA_BYTES;
  if (!source.exists || source.isDirectory || !source.size || source.size > maxBytes) throw new Error(input.kind === 'image' ? 'حجم الصورة يجب ألا يتجاوز 5 ميغابايت.' : input.kind === 'audio' ? 'حجم التسجيل الصوتي يجب ألا يتجاوز 8 ميغابايت.' : 'حجم الملف يجب ألا يتجاوز 15 ميغابايت.');
  await FileSystem.makeDirectoryAsync(MEDIA_DIRECTORY, { intermediates: true }).catch(() => undefined);
  const operationId = input.operationId || createChatMediaOperationId(input.kind);
  if (!OP_ID_PATTERN.test(operationId)) throw new Error('معرّف عملية المرفق غير صالح.');
  const fileName = safeName(input.fileName);
  const replyToMessageId = input.replyToMessageId?.trim() || null;
  if (replyToMessageId && replyToMessageId.length > 128) throw new Error('معرّف الرسالة المقتبسة غير صالح.');
  const destination = `${MEDIA_DIRECTORY}${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${fileName}`;
  await FileSystem.copyAsync({ from: input.uri, to: destination });
  const copied = await FileSystem.getInfoAsync(destination);
  if (!copied.exists || copied.isDirectory || copied.size !== source.size) { await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => undefined); throw new Error('لم يكتمل حفظ المرفق محليًا؛ أعد المحاولة.'); }
  const db = await database();
  try {
    await db.withExclusiveTransactionAsync(async txn => {
      const count = await txn.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM chat_media_outbox WHERE owner_id = ?', input.ownerId);
      if ((count?.count ?? 0) >= MAX_PENDING_MEDIA) throw new Error('طابور المرفقات ممتلئ. أرسل المرفقات المحفوظة أولًا.');
      await txn.runAsync('INSERT INTO chat_media_outbox (id, owner_id, conversation_id, kind, uri, file_name, mime_type, size_bytes, reply_to_message_id, operation_id, created_at, attempts, next_attempt_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL)', `chat-media:${operationId}`, input.ownerId, input.conversationId, input.kind, destination, fileName, input.mimeType, copied.size, replyToMessageId, operationId, Date.now());
    });
  } catch (error) { await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => undefined); throw error; }
  const row = await db.getFirstAsync<Row>('SELECT * FROM chat_media_outbox WHERE operation_id = ?', operationId);
  if (!row) throw new Error('تعذر التحقق من حفظ المرفق في طابور الإرسال.');
  return map(row);
}
export async function listChatMediaOutbox(ownerId: string): Promise<ChatMediaOutboxItem[]> { if (!ownerId.trim()) return []; const db = await database(); return (await db.getAllAsync<Row>('SELECT * FROM chat_media_outbox WHERE owner_id = ? ORDER BY created_at ASC LIMIT ?', ownerId, MAX_PENDING_MEDIA)).map(map); }
export async function listDueChatMediaOutbox(ownerId: string, now = Date.now()): Promise<ChatMediaOutboxItem[]> { if (!ownerId.trim()) return []; const db = await database(); return (await db.getAllAsync<Row>('SELECT * FROM chat_media_outbox WHERE owner_id = ? AND next_attempt_at <= ? AND attempts < ? ORDER BY created_at ASC LIMIT ?', ownerId, now, MAX_ATTEMPTS, MAX_PENDING_MEDIA)).map(map); }
export async function acknowledgeChatMedia(operationId: string, ownerId: string): Promise<void> { const db = await database(); const row = await db.getFirstAsync<Row>('SELECT * FROM chat_media_outbox WHERE operation_id = ? AND owner_id = ?', operationId, ownerId); if (!row) return; await db.runAsync('DELETE FROM chat_media_outbox WHERE operation_id = ? AND owner_id = ?', operationId, ownerId); if (isOwnedMediaUri(row.uri)) await FileSystem.deleteAsync(row.uri, { idempotent: true }).catch(() => undefined); }
export async function deferChatMedia(operationId: string, ownerId: string, error: unknown): Promise<void> { const db = await database(); const message = (error instanceof Error ? error.message : 'تعذرت مزامنة المرفق.').slice(0, 400); await db.runAsync('UPDATE chat_media_outbox SET next_attempt_at = ? + MIN(5000 * (1 << MIN(attempts, 10)), 3600000), attempts = attempts + 1, last_error = ? WHERE operation_id = ? AND owner_id = ?', Date.now(), message, operationId, ownerId); }
export async function discardChatMedia(operationId: string, ownerId: string): Promise<void> { await acknowledgeChatMedia(operationId, ownerId); }
/** Remove queued media for a deleted inbox thread and erase only app-owned copies. */
export async function discardChatMediaForConversation(
  ownerId: string,
  conversationId: string,
): Promise<number> {
  if (!ownerId.trim() || !conversationId.trim()) return 0;
  const db = await database();
  const rows = await db.getAllAsync<{ uri: string; operation_id: string }>(
    'SELECT uri, operation_id FROM chat_media_outbox WHERE owner_id = ? AND conversation_id = ?',
    ownerId,
    conversationId,
  );
  if (!rows.length) return 0;
  await db.withExclusiveTransactionAsync(async txn => {
    await txn.runAsync(
      'DELETE FROM chat_media_outbox WHERE owner_id = ? AND conversation_id = ?',
      ownerId,
      conversationId,
    );
  });
  for (const row of rows) {
    if (isOwnedMediaUri(row.uri)) {
      await FileSystem.deleteAsync(row.uri, { idempotent: true }).catch(() => undefined);
    }
  }
  return rows.length;
}

/** Reset the retry schedule for one failed attachment owned by the active account. */
export async function retryChatMedia(operationId: string, ownerId: string): Promise<boolean> {
  if (!operationId.trim() || !ownerId.trim()) return false;
  const db = await database();
  const result = await db.runAsync('UPDATE chat_media_outbox SET attempts = 0, next_attempt_at = 0, last_error = NULL WHERE operation_id = ? AND owner_id = ?', operationId, ownerId);
  return result.changes === 1;
}

/** Called by the sync worker when the server permanently rejects the media
 *  (400/404/422). Deletes immediately so the queue doesn't loop forever. */
export async function discardRejectedChatMedia(operationId: string, ownerId: string): Promise<boolean> {
  return acknowledgeChatMedia(operationId, ownerId).then(() => true).catch(() => false);
}


const ORPHAN_MEDIA_MIN_AGE_MS = 24 * 60 * 60 * 1_000;

/** Delete only old app-owned media files that are not referenced by any queued operation. */
export async function cleanupStaleChatMediaFiles(
  now = Date.now(),
  minimumAgeMs = ORPHAN_MEDIA_MIN_AGE_MS,
): Promise<{ scanned: number; deleted: number; retained: number }> {
  if (!FileSystem.documentDirectory) return { scanned: 0, deleted: 0, retained: 0 };
  const directory = await FileSystem.getInfoAsync(MEDIA_DIRECTORY).catch(() => ({ exists: false } as { exists: boolean }));
  if (!directory.exists || !('isDirectory' in directory) || !directory.isDirectory) return { scanned: 0, deleted: 0, retained: 0 };
  const db = await database();
  const referencedRows = await db.getAllAsync<{ uri: string }>('SELECT uri FROM chat_media_outbox');
  const referenced = new Set(referencedRows.map(row => row.uri));
  const names = await FileSystem.readDirectoryAsync(MEDIA_DIRECTORY);
  let scanned = 0; let deleted = 0; let retained = 0;
  for (const name of names) {
    if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') continue;
    const uri = `${MEDIA_DIRECTORY}${name}`;
    const info = await FileSystem.getInfoAsync(uri).catch(() => ({ exists: false } as { exists: boolean }));
    if (!info.exists || ('isDirectory' in info && info.isDirectory) || !('modificationTime' in info) || typeof info.modificationTime !== 'number') continue;
    if (now - info.modificationTime * 1_000 < minimumAgeMs) continue;
    scanned += 1;
    if (referenced.has(uri)) { retained += 1; continue; }
    try { await FileSystem.deleteAsync(uri, { idempotent: true }); deleted += 1; }
    catch { retained += 1; }
  }
  return { scanned, deleted, retained };
}
