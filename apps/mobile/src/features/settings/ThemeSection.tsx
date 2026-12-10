import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { Notice, SectionCard, SectionHeader } from '@/components/ui';
import { useAppTheme, type ThemeMode } from '@/theme/ThemeProvider';
import { colors as lightColors, darkColors } from '@/theme/tokens';
import { createSettingsStyles } from './settings.styles';

const OPTIONS = [
  { mode: 'system', label: 'حسب الجهاز', palette: null },
  { mode: 'light', label: 'فاتح', palette: lightColors },
  { mode: 'dark', label: 'داكن', palette: darkColors },
] as const;

/** اختيار مظهر التطبيق (نظام / فاتح / داكن). يُحفظ عبر `ThemeProvider`. */
export function ThemeSection() {
  const { colors, mode, setMode } = useAppTheme();
  const styles = useMemo(() => createSettingsStyles(colors), [colors]);
  const [persistFailed, setPersistFailed] = useState(false);

  const choose = async (next: ThemeMode) => {
    setPersistFailed(false);
    const saved = await setMode(next);
    if (!saved) setPersistFailed(true);
  };

  return (
    <SectionCard>
      <SectionHeader title="المظهر" subtitle="اختر ألوان التطبيق على هذا الجهاز." />
      <View style={styles.segment} accessibilityRole="radiogroup" accessibilityLabel="مظهر التطبيق">
        {OPTIONS.map((option) => {
          const active = option.mode === mode;
          return (
            <Pressable
              key={option.mode}
              accessibilityRole="radio"
              accessibilityState={{ checked: active, selected: active }}
              accessibilityLabel={option.label}
              onPress={() => void choose(option.mode)}
              style={({ pressed }) => [styles.segmentItem, active && styles.segmentItemActive, pressed && styles.pressed]}
            >
              <View style={styles.segmentVisual} accessible={false} importantForAccessibility="no-hide-descendants">
                {active ? <AppIcon name="check" size={19} color={colors.brandOnSoft} /> : option.palette ? (
                  <View style={[styles.themeSwatch, { backgroundColor: option.palette.surface, borderColor: colors.borderStrong }]}>
                    <View style={[styles.swatchLine, { backgroundColor: option.palette.muted }]} />
                  </View>
                ) : <AppIcon name="settings" size={19} color={colors.muted} />}
              </View>
              <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {persistFailed ? <Notice tone="warning">تعذّر حفظ الاختيار؛ سيبقى مطبّقًا حتى إغلاق التطبيق.</Notice> : null}
    </SectionCard>
  );
}
