import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import { apiRequest, getAdaptiveMobileTimeoutMs } from '@/api/client';
import { getMobileNetworkTier } from '@/lib/connectivity-state';
import * as FileSystem from 'expo-file-system/legacy';

type Envelope<T> = SharedApiEnvelope<T>;
export type DirectImagePurpose = 'ads' | 'products' | 'service-listings' | 'requests';
export type MobileImageAsset = {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
};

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

const MAX_IMAGES = 10;
// Server caps differ per purpose (requests.validation.ts: attachedImages max 5).
const MAX_IMAGES_BY_PURPOSE: Partial<Record<DirectImagePurpose, number>> = { requests: 5 };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_CONCURRENCY = 2;

function unwrap<T>(response: Envelope<T>, fallback: string): T {
  if (!response || response.success !== true || response.data === undefined) {
    throw new Error(response?.message || fallback);
  }
  return response.data;
}

async function validateAssets(assets: MobileImageAsset[], purpose: DirectImagePurpose): Promise<number> {
  let totalBytes = 0;
  const maxImages = MAX_IMAGES_BY_PURPOSE[purpose] ?? MAX_IMAGES;
  if (assets.length < 1 || assets.length > maxImages) {
    throw new Error(`يمكن رفع من صورة واحدة إلى ${maxImages} صور.`);
  }
  for (const asset of assets) {
    const mimeType = asset.mimeType || 'image/jpeg';
    if (!asset.uri?.trim() || !/^image\/(jpeg|jpg|png|webp)$/i.test(mimeType)) {
      throw new Error('إحدى الصور المحددة غير صالحة.');
    }

    let fileSize = asset.fileSize;
    if (fileSize === undefined || fileSize === null) {
      const info = await FileSystem.getInfoAsync(asset.uri);
      if (!info.exists || info.isDirectory || typeof info.size !== 'number') {
        throw new Error('تعذر التحقق من حجم إحدى الصور؛ أعد اختيار الصورة.');
      }
      fileSize = info.size;
    }
    if (!Number.isFinite(fileSize) || fileSize < 1 || fileSize > MAX_IMAGE_BYTES) {
      throw new Error('يجب أن يكون حجم الصورة أكبر من صفر وألا يتجاوز 5MB.');
    }
    totalBytes += fileSize;
  }
  if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
    throw new Error('إجمالي حجم الصور يتجاوز 20MB؛ قلّل عدد الصور أو اختر صورًا أصغر لتجنب انقطاع الرفع على الإنترنت الضعيف.');
  }
  return totalBytes;
}

async function mapLimit<T, R>(items: T[], limit: number, controller: AbortController, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (firstError === undefined && !controller.signal.aborted) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        const item = items[index];
        if (item === undefined) throw new Error('بيانات رفع الصورة غير مكتملة.');
        results[index] = await mapper(item, index);
      } catch (error) {
        firstError = error;
        controller.abort();
        return;
      }
    }
  });
  await Promise.all(workers);
  if (firstError !== undefined) throw firstError;
  return results;
}

async function uploadOne(asset: MobileImageAsset, intent: DirectUploadIntent, signal: AbortSignal, timeoutMs: number): Promise<void> {
  const form = new FormData();
  form.append('timestamp', String(intent.timestamp));
  form.append('public_id', intent.publicId);
  form.append('tags', intent.tags);
  form.append('overwrite', String(intent.overwrite));
  form.append('transformation', intent.transformation);
  form.append('api_key', intent.apiKey);
  form.append('signature', intent.signature);
  form.append('file', {
    uri: asset.uri,
    name: asset.fileName || `marketplat-${Date.now()}.jpg`,
    type: asset.mimeType || 'image/jpeg',
  } as unknown as Blob);

  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (controller.signal.aborted) throw new Error('تم إلغاء رفع الصور.');
    const response = await fetch(intent.uploadUrl, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null) as {
      public_id?: unknown;
      error?: { message?: string };
    } | null;
    if (!response.ok) {
      const uploadError = new Error(payload?.error?.message || `فشل رفع الصورة (${response.status}).`);
      Object.assign(uploadError, { status: response.status });
      throw uploadError;
    }
    if (payload?.public_id !== intent.publicId) {
      throw new Error('لم تتطابق هوية الصورة بعد الرفع.');
    }
  } catch (error) {
    if (controller.signal.aborted && !signal.aborted) throw new Error('انتهت مهلة رفع الصورة.');
    if (signal.aborted) throw new Error('تم إلغاء رفع الصور.');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abortFromParent);
  }
}

/** Upload image bytes from the device to Cloudinary, returning only API-issued public IDs. */
export async function uploadMobileImagesDirect(
  assets: MobileImageAsset[],
  purpose: DirectImagePurpose,
  token: string,
  csrfToken?: string | null,
  externalSignal?: AbortSignal,
): Promise<string[]> {
  if (!assets.length) return [];
  const totalBytes = await validateAssets(assets, purpose);
  const tier = getMobileNetworkTier();
  const concurrency = tier === 'fast' || tier === 'normal' ? Math.min(MAX_CONCURRENCY, assets.length) : 1;
  const timeoutMs = getAdaptiveMobileTimeoutMs(true, totalBytes);
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  try {
    if (controller.signal.aborted) throw new Error('تم إلغاء رفع الصور.');
    const intentResponse = await apiRequest<Envelope<{ intents: DirectUploadIntent[] }>>(
      '/api/v1/media/direct/intents',
      {
        method: 'POST',
        token,
        signal: controller.signal,
        headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined,
        body: JSON.stringify({ purpose, count: assets.length }),
      },
    );
    const { intents } = unwrap(intentResponse, 'تعذر تجهيز رفع الصور.');
    if (!Array.isArray(intents) || intents.length !== assets.length) {
      throw new Error('لم يصدر الخادم تصاريح رفع كافية.');
    }
    await mapLimit(assets, concurrency, controller, (asset, index) => {
      const intent = intents[index];
      if (!intent) throw new Error('بيانات تصريح رفع الصورة غير مكتملة.');
      return uploadOne(asset, intent, controller.signal, timeoutMs);
    }).catch((error: unknown) => {
      controller.abort();
      throw error;
    });
    if (externalSignal?.aborted) throw new Error('تم إلغاء رفع الصور.');
    return intents.map(intent => intent.publicId);
  } finally {
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}
