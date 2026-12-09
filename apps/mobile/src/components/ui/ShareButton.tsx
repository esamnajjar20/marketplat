import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useRef, useState } from 'react';
import {} from 'react-native';
import { shareMarketPlatResource, type ShareableResource } from '@/features/sharing/deep-links';
import { sizes, typography } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppIcon } from '@/components/Icons';
import { showToast } from '@/lib/toast';
export function ShareButton({ resource, id, title, label = 'مشاركة', compact = false, iconOnly = false }: { iconOnly?: boolean; resource: ShareableResource; id: string; title: string; label?: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const { colors } = useAppTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${title}`} disabled={busy} onPress={() => { if (busyRef.current) return; busyRef.current = true; setBusy(true); void shareMarketPlatResource(resource, id, title).catch((e) => showToast('تعذرت المشاركة', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error')).finally(() => { busyRef.current = false; setBusy(false); }); }} style={{ minWidth: compact ? 44 : sizes.touchTarget, minHeight: sizes.touchTarget, paddingHorizontal: compact ? 8 : 12, justifyContent: 'center', alignItems: 'center' }}>{iconOnly ? <AppIcon name="share" size={20} color={colors.brand} /> : <Text style={{ color: colors.brand, ...typography.captionStrong }}>{busy ? 'جارٍ…' : label}</Text>}</Pressable>;
}
