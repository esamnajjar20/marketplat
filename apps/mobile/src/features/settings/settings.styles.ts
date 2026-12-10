import { StyleSheet } from 'react-native';
import { fontSizes, fontWeights, radius, sizes, spacing, ux, type ColorPalette } from '@/theme/tokens';

/** أنماط شاشة الإعدادات وأقسامها — كلها من tokens، وتتبع الثيم عبر `palette`. */
export function createSettingsStyles(palette: ColorPalette) {
  return StyleSheet.create({
    group: { gap: spacing.md },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      minHeight: sizes.touchTarget,
    },
    rowText: { flex: 1, minWidth: 0, gap: spacing.xxs },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
    segment: { flexDirection: 'row', gap: spacing.sm },
    segmentItem: {
      flex: 1,
      minHeight: sizes.touchTarget,
      paddingVertical: spacing.sm,
      gap: spacing.xs,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.control,
      borderWidth: 1,
      borderColor: palette.border,
      backgroundColor: palette.surface,
      paddingHorizontal: spacing.sm,
    },
    segmentVisual: { height: 20, justifyContent: 'center', alignItems: 'center' },
    themeSwatch: { width: 22, height: 16, borderWidth: 1, borderRadius: radius.xs, alignItems: 'center', justifyContent: 'center' },
    swatchLine: { width: 10, height: 2, borderRadius: radius.pill },
    segmentItemActive: { borderColor: palette.brand, backgroundColor: palette.brandSoft },
    segmentText: { textAlign: 'center', color: palette.ink, fontSize: fontSizes[13], fontWeight: fontWeights.semibold },
    segmentTextActive: { color: palette.brandOnSoft },
    timeRow: { flexDirection: 'row', gap: spacing.md },
    timeField: { flex: 1, minWidth: 0 },
    pressed: { opacity: ux.pressedOpacity },
  });
}
