import { formatDate } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { View } from 'react-native';
import { radius, spacing } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
const LABELS: Record<string, string> = {
  PENDING: 'تم إرسال الطلب', ACCEPTED: 'قُبل الطلب', REJECTED: 'رُفض الطلب', IN_PROGRESS: 'بدأ التنفيذ', COMPLETED: 'اكتمل الطلب', CANCELLED: 'أُلغي الطلب', EXPIRED: 'انتهت صلاحية الطلب', DISPUTED: 'الطلب قيد المراجعة'
};
const ORDER = [
  'PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED'
];
type TimelineEvent = {
  key: string;
  date?: string | null;
  label: string;
};
export function ServiceRequestTimeline({ status, createdAt, respondedAt }: {
  status?: string;
  createdAt?: string;
  respondedAt?: string | null;
}) {
  const { colors } = useAppTheme();
  const current = ORDER.indexOf(status || 'PENDING');
  const terminal = [
    'REJECTED', 'CANCELLED', 'EXPIRED', 'DISPUTED'
  ].includes(status || '');
  // Server stamps respondedAt on every provider transition (it is overwritten, so it is the
  // date of the LATEST change, not of the first response). Attach it only to the last step and
  // never emit a second step for the same status.
  const steps: string[] = terminal
    ? ['PENDING', status as string]
    : ORDER.slice(0, Math.max(current, 0) + 1);
  const events: TimelineEvent[] = steps.map((key, i) => ({
    key,
    date: i === 0 ? createdAt : (i === steps.length - 1 ? respondedAt : null),
    label: LABELS[key] || 'تم تحديث حالة الطلب',
  }));
  return <View style={{ gap: spacing.md }}><Text tone="ink" strong size={16}>تسلسل حالة الطلب</Text>{events.map((event, i) => {
    const complete = terminal ? i === events.length - 1 : true;
    const dateText = event.date ? formatDate(event.date) : '';
    return <View key={`${event.key}-${i}`} style={{
      flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start'
    }}><View style={{
      width: 24, alignItems: 'center'
    }}><View style={{
      width: 12, height: 12, borderRadius: radius.pill, backgroundColor: complete ? colors.success : colors.borderStrong, marginTop: spacing.xs
    }}/>{i < events.length - 1 ? <View style={{
      width: 2, height: 30, backgroundColor: colors.border
    }}/> : null}</View><View style={{
      flex: 1, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.card, padding: spacing.md, gap: spacing.xs
    }}><Text tone="ink" strong>{event.label}</Text>{dateText ? <Text tone="muted" size={12}>{dateText}</Text> : null}</View></View>;
  })}</View>;
}
