/**
 * حالة المفضلة مع outbox — مستخرجة من شاشة الرئيسية لإعادة الاستخدام
 * في favorites.tsx / تفاصيل الإعلان / الرئيسية.
 */
import { secureRandomToken } from '@/lib/operation-id';
import { useCallback, useEffect, useRef, useState } from 'react';
import {} from 'react-native';
import { useAuthUser } from '@/features/auth/AuthContext';
import {
  enqueueFavoriteState,
  readFavoriteAdIds,
  updateFavoriteAdId,
} from '@/features/ads/favorites.store';
import { useStableCallback } from '@/hooks/useStableCallback';
import { logger } from '@/lib/logger';
import { showToast } from '@/lib/toast';

export function useFavorites() {
  const { user } = useAuthUser();
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const favoriteIdsRef = useRef<string[]>([]);
  const [ready, setReady] = useState(false);
  const toggleSeq = useRef(0);

  useEffect(() => {
    let active = true;
    setReady(false);
    readFavoriteAdIds(user?.id)
      .then((ids) => {
        if (!active) return;
        favoriteIdsRef.current = ids;
        setFavoriteIds(ids);
        setReady(true);
      })
      .catch((error) => {
        logger.warn('favorites', 'failed to load', {
          message: error instanceof Error ? error.message : String(error),
        });
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  useEffect(() => {
    favoriteIdsRef.current = favoriteIds;
  }, [favoriteIds]);

  const isFavorite = useCallback(
    (id: string) => favoriteIdsRef.current.includes(id) || favoriteIds.includes(id),
    [favoriteIds],
  );

  const toggleFavorite = useStableCallback(async (id: string) => {
    const seq = ++toggleSeq.current;
    const previous = favoriteIdsRef.current;
    const wasFavorited = previous.includes(id);
    const favorited = !wasFavorited;
    const next = favorited ? [...previous, id] : previous.filter((item) => item !== id);
    favoriteIdsRef.current = next;
    setFavoriteIds(next);
    try {
      if (user?.id) {
        const operationId = `fav-${Date.now()}-${secureRandomToken(8)}`;
        await enqueueFavoriteState({
          userId: user.id,
          adId: id,
          favorited,
          previousFavorited: wasFavorited,
          operationId,
        });
      }
      // قراءة-تعديل-كتابة متسلسلة على المخزن: لا نكتب قائمتنا الموجودة في الذاكرة فوق ما غيّرته
      // شاشة أخرى (مثل تفاصيل الإعلان) بينما الرئيسية ما زالت مفتوحة بقائمة قديمة.
      await updateFavoriteAdId(id, favorited, user?.id);
      // نتجاهل المطابقة إذا بدأت نقرة أحدث حتى لا نمسح تغييرها المتفائل.
      if (seq === toggleSeq.current) {
        const persisted = await readFavoriteAdIds(user?.id);
        if (seq === toggleSeq.current) {
          favoriteIdsRef.current = persisted;
          setFavoriteIds(persisted);
        }
      }
    } catch (error) {
      const cached = await readFavoriteAdIds(user?.id).catch(() => previous);
      favoriteIdsRef.current = cached;
      setFavoriteIds(cached);
      showToast('تعذر حفظ المفضلة', error instanceof Error ? error.message : 'لم يتم حفظ التغيير على الجهاز.', 'error');
    }
  });

  return {
    favoriteIds,
    ready,
    isFavorite,
    toggleFavorite,
  };
}
