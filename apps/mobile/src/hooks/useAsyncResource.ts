/**
 * نمط موحّد لتحميل مورد غير متزامن: loading / error / refresh / data.
 * يغطي التكرار الشائع في الشاشات دون فرض TanStack Query.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/api/client';
import { logger } from '@/lib/logger';
import { createKeyedResourceGate } from '@/lib/keyed-resource-gate';

export type AsyncResourceState<T> = {
  data: T | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  /**
   * true عندما تُعرض نسخة كاش وفشل تحديثها من الشبكة. يتيح للشاشة إظهار مؤشر
   * «تعذّر التحديث» بدل ترك بيانات قديمة تبدو محدّثة. يُصفَّر عند نجاح التحديث.
   */
  stale: boolean;
  reload: (opts?: { soft?: boolean }) => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
};

type Options<T> = {
  /** مفتاح لإعادة التحميل عند تغيّره (مثل userId أو فلاتر) */
  key?: string;
  /** لا يحمّل تلقائيًا عند التركيب */
  manual?: boolean;
  mapError?: (error: unknown) => string;
  tag?: string;
  initialData?: T | null;
  /**
   * قراءة اختيارية من الكاش المحلي قبل الشبكة (للتحميل الكامل فقط، لا للتحديث الناعم).
   * إن وُجدت نسخة تُعرض فورًا ثم تُستبدل بنتيجة الشبكة؛ وإن فشلت الشبكة بعد عرضها تبقى النسخة
   * ظاهرة دون خطأ. فشل القراءة نفسها لا يمنع طلب الشبكة.
   */
  readCached?: () => Promise<T | null>;
};

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'name' in error && (error as { name?: unknown }).name === 'AbortError');
}

function defaultMapError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'تعذر تحميل البيانات.';
}

export function useAsyncResource<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  options: Options<T> = {},
): AsyncResourceState<T> {
  const {
    key = '',
    manual = false,
    mapError = defaultMapError,
    tag = 'resource',
    initialData = null,
    readCached,
  } = options;

  const [data, setDataState] = useState<T | null>(initialData);
  const [loading, setLoading] = useState(!manual);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const seq = useRef(0);
  const fetcherRef = useRef(fetcher);
  const mapErrorRef = useRef(mapError);
  const tagRef = useRef(tag);
  const readCachedRef = useRef(readCached);
  const controllerRef = useRef<AbortController | null>(null);
  fetcherRef.current = fetcher;
  mapErrorRef.current = mapError;
  tagRef.current = tag;
  readCachedRef.current = readCached;

  // Per-account separation: data and errors loaded under a previous key (another
  // account, entity or filter) must not render under the new key while its first
  // fetch is in flight — the list counterpart usePaginatedList clears items on key
  // change for the same reason. The key itself is tracked in a ref because reload
  // is intentionally key-independent (stable identity).
  const keyRef = useRef(key);
  keyRef.current = key;
  const dataGateRef = useRef(createKeyedResourceGate(initialData != null ? key : null));
  const errorGateRef = useRef(createKeyedResourceGate());

  const setData = useCallback<React.Dispatch<React.SetStateAction<T | null>>>((value) => {
    // Local mutations (e.g. removing a row) apply to the currently shown list.
    dataGateRef.current.markFor(keyRef.current);
    setDataState(value);
  }, []);

  const reload = useCallback(
    async (opts?: { soft?: boolean }) => {
      const requestId = ++seq.current;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const soft = opts?.soft === true;
      if (soft) setRefreshing(true);
      else setLoading(true);
      setError(null);
      let shownCached = false;
      try {
        if (!soft && readCachedRef.current) {
          try {
            const cached = await readCachedRef.current();
            if (cached != null && requestId === seq.current && !controller.signal.aborted) {
              shownCached = true;
              dataGateRef.current.markFor(keyRef.current);
              setDataState(cached);
              setLoading(false);
            }
          } catch {
            // فشل الكاش المحلي لا يجب أن يمنع القراءة من الشبكة.
          }
        }
        if (requestId !== seq.current || controller.signal.aborted) return;
        const result = await fetcherRef.current(controller.signal);
        if (requestId !== seq.current || controller.signal.aborted) return;
        dataGateRef.current.markFor(keyRef.current);
        setDataState(result);
        setStale(false);
      } catch (e) {
        if (requestId !== seq.current || controller.signal.aborted || isAbortError(e)) return;
        const message = mapErrorRef.current(e);
        logger.warn(tagRef.current, 'load failed', { message });
        // A confirmed moderation response overrides any stale local snapshot.
        // Never keep showing cached public content after the API says its owner is blocked.
        if (e instanceof ApiError && e.code === 'PUBLIC_ACCOUNT_BLOCKED') {
          dataGateRef.current.clear();
          setDataState(null);
          errorGateRef.current.markFor(keyRef.current);
          setError('هذا الحساب محظور، ولا يمكن عرض محتواه.');
          return;
        }
        // نسخة الكاش المعروضة تبقى بدل استبدالها بشاشة خطأ، مع مؤشر أنها قديمة.
        if (shownCached) {
          setStale(true);
          return;
        }
        errorGateRef.current.markFor(keyRef.current);
        setError(message);
      } finally {
        if (requestId === seq.current) {
          setLoading(false);
          setRefreshing(false);
          if (controllerRef.current === controller) controllerRef.current = null;
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!manual) void reload();
    return () => {
      // Ignore any completion after unmount/key change and release the network request.
      seq.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
    // key يُعيد التشغيل عند تغيّر الاعتماديات الخارجية
  }, [key, manual, reload]);

  return {
    data: dataGateRef.current.visible(data, key),
    loading,
    refreshing,
    error: errorGateRef.current.visible(error, key),
    stale: stale && dataGateRef.current.ownerKey() === key,
    reload,
    setData,
  };
}
