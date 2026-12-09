'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { storesApi } from '@/api/stores.api';
import { queryKeys } from '@/lib/queryKeys';
import { invalidateStoreProfileCaches } from '@/lib/queryInvalidation';
import { parseApiError } from '@/lib/errorParser';
import { toastMutationError } from '@/lib/mutationFeedback';
import { toast } from 'sonner';
import type { CreateStorePayload, UpdateStorePayload } from '@/types/store.types';

/**
 * POST /stores — one-time store creation. On success, invalidates the
 * "my store" query so useMyStore() picks up the new store instead of
 * continuing to show the create-a-store CTA.
 */
export function useCreateStore() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: CreateStorePayload) =>
      storesApi.create(payload).then((r) => r.data.data),
    onSuccess: (store) => {
      // Write the created store straight into me(): the query is currently in
      // its 404 error state with no data, so a plain invalidate would flip
      // MyStoreHub back to its full-page spinner before the hub renders.
      if (store) {
        queryClient.setQueryData(queryKeys.stores.me(), store);
        void invalidateStoreProfileCaches(queryClient, store.id, { skipMe: true });
      } else {
        void queryClient.invalidateQueries({ queryKey: queryKeys.stores.me() });
      }
      toast.success('تم إنشاء المتجر بنجاح');
    },
    onError: toastMutationError,
  });
}

/** PATCH /stores/me — partial update. */
export function useUpdateStore() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: UpdateStorePayload) =>
      storesApi.updateMyStore(payload).then((r) => r.data.data),
    onSuccess: (store) => {
      // Invalidate only profile-dependent collections and the known detail;
      // analytics, member lists and follow membership are unaffected by edits.
      void invalidateStoreProfileCaches(queryClient, store?.id);
      if (store) queryClient.setQueryData(queryKeys.stores.me(), store);
      toast.success('تم حفظ التعديلات');
    },
    onError: toastMutationError,
  });
}

/**
 * POST /stores/me/logo — uploads a new logo. Mirrors useUploadAvatar's
 * toast.promise shape (a single small file, not worth a dedicated
 * progress bar).
 */
export function useUploadStoreLogo() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (file: File) => {
      const promise = storesApi.uploadLogo(file).then((r) => r.data.data);
      toast.promise(promise, {
        loading: 'جارٍ رفع الشعار…',
        success: 'تم تحديث شعار المتجر',
        error: (err) => parseApiError(err).message,
      });
      return promise;
    },
    onSuccess: (store) => {
      void invalidateStoreProfileCaches(queryClient, store?.id);
      if (store) queryClient.setQueryData(queryKeys.stores.me(), store);
    },
  });
}

/** POST /stores/me/cover — uploads a new cover photo. Same shape as useUploadStoreLogo. */
export function useUploadStoreCover() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (file: File) => {
      const promise = storesApi.uploadCover(file).then((r) => r.data.data);
      toast.promise(promise, {
        loading: 'جارٍ رفع صورة الغلاف…',
        success: 'تم تحديث صورة الغلاف',
        error: (err) => parseApiError(err).message,
      });
      return promise;
    },
    onSuccess: (store) => {
      void invalidateStoreProfileCaches(queryClient, store?.id);
      if (store) queryClient.setQueryData(queryKeys.stores.me(), store);
    },
  });
}

/**
 * POST /stores/:id/follow — toggles follow/unfollow. Optimistic update
 * on the store detail query's follower count would require guessing
 * the shape of `_count`, so this simply invalidates on settle — the
 * detail page refetches with the accurate count from the server.
 *
 * Keep the single-target follows.status cache used by StoreHeader in sync
 * immediately; invalidate the paginated followed-stores query for list screens.
 */
export function useToggleStoreFollow() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (storeId: string) => storesApi.toggleFollow(storeId).then((r) => r.data.data),
    onSuccess: (data, storeId) => {
      queryClient.setQueryData<boolean>(
        queryKeys.follows.status('STORE', storeId),
        data?.action === 'followed',
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.stores.detail(storeId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.stores.followed() });
      toast.success(data?.action === 'followed' ? 'تمت متابعة المتجر' : 'تم إلغاء متابعة المتجر');
    },
    onError: toastMutationError,
  });
}

export function useRequestStoreFeature() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => storesApi.requestFeature().then((r) => r.data.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.stores.me() });
      toast.success('تم إرسال طلب تمييز المتجر — تراجعه الإدارة قريبًا');
    },
    onError: toastMutationError,
  });
}
