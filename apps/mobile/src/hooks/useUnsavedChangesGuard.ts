import { useEffect, useRef } from 'react';
import { useNavigation } from 'expo-router';
import { confirmAlert } from '@/lib/confirm';

type GuardOptions = {
  /** القيمة الحالية للنموذج (تُقارَن كنص JSON بلقطة الأساس). */
  value: unknown;
  /** يصبح true عند اكتمال تحميل النموذج واستعادة المسودة؛ تُلتقط لقطة الأساس عندها مرة واحدة. */
  ready: boolean;
  /** يعطّل الحارس مؤقتًا (مثلًا أثناء الحفظ). */
  disabled?: boolean;
  /** نص الرسالة الإضافي حول المسودة. */
  message?: string;
};

type RemoveEvent = { data: { action: { type: string } }; preventDefault: () => void };
type GuardNavigation = {
  addListener: (type: 'beforeRemove', listener: (event: RemoveEvent) => void) => () => void;
  dispatch: (action: RemoveEvent['data']['action']) => void;
};

const BACK_ACTIONS = new Set(['GO_BACK', 'POP', 'POP_TO_TOP']);

function snapshot(value: unknown): string {
  try { return JSON.stringify(value) ?? ''; } catch { return ''; }
}

/**
 * يسأل المستخدم قبل مغادرة محرر فيه تغييرات لم تُحفظ عند الرجوع (زر الرجوع أو إيماءة النظام).
 * يعترض الرجوع فقط (GO_BACK/POP)؛ التنقل بـ replace/navigate بعد الحفظ الناجح لا يتأثر.
 * المسودة تُحفظ تلقائيًا على الجهاز، والرسالة تذكر ذلك صراحة.
 */
export function useUnsavedChangesGuard({ value, ready, disabled = false, message }: GuardOptions): void {
  const navigation = useNavigation() as unknown as GuardNavigation;
  const baseline = useRef<string | null>(null);
  const current = snapshot(value);

  useEffect(() => {
    if (ready && baseline.current === null) baseline.current = current;
    if (!ready) baseline.current = null;
  }, [ready, current]);

  const dirty = ready && baseline.current !== null && baseline.current !== current;
  const active = dirty && !disabled;
  const activeRef = useRef(false);
  activeRef.current = active;

  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', (event: RemoveEvent) => {
      if (!activeRef.current) return;
      if (!BACK_ACTIONS.has(event.data.action.type)) return;
      event.preventDefault();
      confirmAlert(
        'مغادرة المحرر؟',
        message ?? 'لديك تغييرات لم تُرسل بعد. تم حفظها كمسودة على هذا الجهاز وستجدها عند فتح المحرر مرة أخرى.',
        [
          { text: 'البقاء', style: 'cancel' },
          { text: 'مغادرة', style: 'destructive', onPress: () => navigation.dispatch(event.data.action) },
        ],
      );
    });
    return unsubscribe;
  }, [navigation, message]);
}
