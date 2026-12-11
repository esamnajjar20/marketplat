import { apiClient } from './client';
import type { ApiResponse } from '@/types/api.types';
import { getNetworkPolicy } from '@/lib/networkPolicy';
import { computeUploadTimeoutMs, totalFileBytes } from '@/lib/uploadTimeout';

export type DirectImagePurpose = 'ads' | 'products' | 'service-listings' | 'requests';

type DirectUploadIntent = {
  publicId: string;
  timestamp: number;
  tags: string;
  overwrite: false;
  transformation: string;
  signature: string;
  apiKey: string;
  cloudName: string;
  uploadUrl: string;
};

type DirectIntentResponse = { intents: DirectUploadIntent[] };

const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;

function uploadOne(file: File, intent: DirectUploadIntent, timeoutMs: number, signal: AbortSignal, onProgress: (loaded: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('timestamp', String(intent.timestamp));
    form.append('public_id', intent.publicId);
    form.append('tags', intent.tags);
    form.append('overwrite', String(intent.overwrite));
    form.append('transformation', intent.transformation);
    form.append('api_key', intent.apiKey);
    form.append('signature', intent.signature);
    form.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', intent.uploadUrl, true);
    xhr.withCredentials = false;
    xhr.timeout = timeoutMs;
    const cleanup = () => signal.removeEventListener('abort', abortFromSignal);
    const abortFromSignal = () => xhr.abort();
    signal.addEventListener('abort', abortFromSignal, { once: true });
    if (signal.aborted) {
      cleanup();
      reject(new Error('تم إلغاء رفع الصورة.'));
      return;
    }
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(event.loaded);
    };
    xhr.onerror = () => { cleanup(); reject(new Error('تعذر الاتصال بخدمة رفع الصور.')); };
    xhr.ontimeout = () => { cleanup(); reject(new Error('انتهت مهلة رفع الصورة.')); };
    xhr.onabort = () => { cleanup(); reject(new Error('تم إلغاء رفع الصورة.')); };
    xhr.onload = () => {
      let payload: { public_id?: unknown; error?: { message?: string } };
      try {
        payload = JSON.parse(xhr.responseText) as typeof payload;
      } catch {
        cleanup();
        reject(new Error('استجابة خدمة رفع الصور غير صالحة.'));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        cleanup();
        reject(new Error(payload.error?.message || `فشل رفع الصورة (${xhr.status}).`));
        return;
      }
      if (payload.public_id !== intent.publicId) {
        cleanup();
        reject(new Error('لم تتطابق هوية الصورة بعد الرفع.'));
        return;
      }
      cleanup();
      onProgress(file.size);
      resolve(intent.publicId);
    };
    xhr.send(form);
  });
}

async function mapLimit<T, R>(items: T[], limit: number, signal: AbortSignal, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (signal.aborted) return;
      const index = next++;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await fn(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}

function validateImageBatch(files: File[]): number {
  if (files.length > 10) throw new Error('يمكن رفع عشر صور كحد أقصى.');
  let totalBytes = 0;
  for (const file of files) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1 || file.size > 5 * 1024 * 1024) {
      throw new Error('يجب أن تكون الصور JPEG أو PNG أو WebP وألا يتجاوز حجم الصورة 5MB.');
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
    throw new Error('إجمالي حجم الصور يتجاوز 20MB؛ قلّل عدد الصور أو اضغطها قبل الرفع لتجنب انقطاع الاتصال.');
  }
  return totalBytes;
}

async function requestDirectIntents(purpose: DirectImagePurpose, count: number, signal?: AbortSignal): Promise<DirectUploadIntent[]> {
  const { data } = await apiClient.post<ApiResponse<DirectIntentResponse>>('/media/direct/intents', {
    purpose,
    count,
  }, { signal });
  const intents = data.data?.intents;
  if (!Array.isArray(intents) || intents.length !== count) {
    throw new Error('لم يصدر الخادم تصاريح رفع كافية.');
  }
  return intents;
}

export type PreparedImageIntents = (count: number) => Promise<DirectUploadIntent[]> | undefined;

/** One best-effort batch per form session. Never recycle used signatures. */
export function prepareProductImageIntents(files: File[], signal: AbortSignal): PreparedImageIntents | undefined {
  if (!files.length || signal.aborted || getNetworkPolicy().tier === 'offline') return;
  try { validateImageBatch(files); } catch { return; }
  const createdAt = Date.now();
  const preparation = requestDirectIntents('products', files.length, signal).catch(() => null);
  let consumed = false;
  return (count) => {
    // The API expires intents at 50 minutes; reserve margin for the upload.
    if (consumed || signal.aborted || count > files.length || Date.now() - createdAt > 40 * 60_000) return;
    consumed = true;
    return preparation.then((intents) => intents?.slice(0, count) ?? requestDirectIntents('products', count, signal));
  };
}

/** Upload image bytes from the browser straight to Cloudinary. Only opaque
 * public IDs return to the API; it resolves canonical URLs after verifying
 * the signed owner/purpose tags via Cloudinary's Admin API. */
export async function uploadImagesDirect(
  files: File[],
  purpose: DirectImagePurpose,
  onProgress?: (percent: number) => void,
  externalSignal?: AbortSignal,
  getPreparedIntents?: PreparedImageIntents,
): Promise<string[]> {
  if (!files.length) return [];
  const totalBytes = validateImageBatch(files);

  const policy = getNetworkPolicy();
  if (policy.tier === 'offline') throw new Error('لا يمكن رفع الصور دون اتصال بالإنترنت.');
  if (externalSignal?.aborted) throw new Error('تم إلغاء رفع الصور.');
  const intents = await (getPreparedIntents?.(files.length) ?? requestDirectIntents(purpose, files.length, externalSignal));
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });

  const activePolicy = getNetworkPolicy();
  if (activePolicy.tier === 'offline') {
    controller.abort();
    externalSignal?.removeEventListener('abort', abortFromCaller);
    throw new Error('انقطع الاتصال قبل بدء رفع الصور.');
  }
  const concurrency = Math.max(1, Math.min(activePolicy.uploadConcurrency || 1, files.length));
  const timeoutMs = computeUploadTimeoutMs(totalFileBytes(files), activePolicy);
  const loaded = new Array<number>(files.length).fill(0);
  const reportProgress = (index: number, bytes: number) => {
    const file = files[index];
    if (!file) return;
    loaded[index] = Math.max(loaded[index] ?? 0, Math.min(file.size, bytes));
    const totalLoaded = loaded.reduce((sum, value) => sum + value, 0);
    onProgress?.(totalBytes > 0 ? Math.min(100, Math.round((totalLoaded / totalBytes) * 100)) : 100);
  };

  try {
    if (controller.signal.aborted) throw new Error('تم إلغاء رفع الصور.');
    const publicIds = await mapLimit(files, concurrency, controller.signal, (file, index) => {
      const intent = intents[index];
      if (!intent) throw new Error('بيانات تصريح رفع الصورة غير مكتملة.');
      return uploadOne(file, intent, timeoutMs, controller.signal, bytes => reportProgress(index, bytes));
    }).catch((error: unknown) => {
      // One failure cancels all remaining XHRs; never keep spending bandwidth
      // after the form has already failed.
      controller.abort();
      throw error;
    });
    if (externalSignal?.aborted) throw new Error('تم إلغاء رفع الصور.');
    onProgress?.(100);
    return publicIds;
  } finally {
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}
