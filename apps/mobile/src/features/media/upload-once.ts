import { ApiError } from '@/api/client';

/**
 * Retrying a create with the same offline operation id must not upload the same
 * photos again. The server treats a replay of (operation id, publicIds) as
 * idempotent and checks upload ownership first, so the ids from the first
 * upload are safe to reuse. Entries expire before the server's 50 minute intent
 * lifetime, and are dropped as soon as the server says the intents are unusable.
 */
type Entry = { fingerprint: string; publicIds: string[]; at: number };
const entries = new Map<string, Entry>();
const MAX_ENTRIES = 20;
export const UPLOAD_REUSE_TTL_MS = 40 * 60 * 1000;

type FingerprintImage = { uri: string; fileName?: string | null; mimeType?: string | null; fileSize?: number | null };

function fingerprintOf(images: FingerprintImage[]): string {
  return images.map((i) => `${i.uri}|${i.fileName ?? ''}|${i.mimeType ?? ''}|${i.fileSize ?? ''}`).join('\n');
}

export async function uploadImagesOnce(
  key: string | undefined,
  images: FingerprintImage[],
  upload: () => Promise<string[]>,
  now: number = Date.now(),
): Promise<string[]> {
  if (!key || images.length === 0) return upload();
  const fingerprint = fingerprintOf(images);
  const cached = entries.get(key);
  if (cached && cached.fingerprint === fingerprint && now - cached.at < UPLOAD_REUSE_TTL_MS) return cached.publicIds;
  entries.delete(key);
  const publicIds = await upload();
  entries.set(key, { fingerprint, publicIds, at: now });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return publicIds;
}

/** Forget the ids once the create succeeded. */
export function forgetUploadedImages(key: string | undefined): void {
  if (key) entries.delete(key);
}

/** Forget the ids when the server rejected them, so the next attempt uploads fresh photos. */
export function dropUploadedImagesOnIntentError(key: string | undefined, error: unknown): void {
  if (!key) return;
  if (error instanceof ApiError && (error.code === 'DIRECT_UPLOAD_ALREADY_CONSUMED' || error.code === 'INVALID_DIRECT_IMAGES' || error.code === 'DUPLICATE_IMAGE')) {
    entries.delete(key);
  }
}

export function _resetUploadOnceForTests(): void {
  entries.clear();
}
