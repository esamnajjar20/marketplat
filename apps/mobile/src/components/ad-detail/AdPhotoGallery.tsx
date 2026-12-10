import { useCallback, useMemo, useState } from 'react';
import { Modal, PanResponder, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme/ThemeProvider';
import { colors as lightColors, radius, spacing, type ColorPalette } from '@/theme/tokens';
import { galleryStepForSwipe, getGalleryIndex, stepGalleryIndex } from './presentation';

export function AdPhotoGallery({ images, title, tone }: { images: string[]; title: string; tone: { bg: string; fg: string } }) {
  const { colors } = useAppTheme();
  const { height } = useWindowDimensions();
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string>();
  const [fullscreen, setFullscreen] = useState(false);
  const available = useMemo(() => [...new Set(images)].filter((uri) => !failed.has(uri)), [images, failed]);
  const index = getGalleryIndex(available, selected);
  const current = available[index];
  const count = available.length;
  const controlsLabel = `الصورة ${index + 1} من ${count}`;
  const move = useCallback((step: number) => setSelected((uri) => available[stepGalleryIndex(getGalleryIndex(available, uri), step, count)]), [available, count]);
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, gesture) => count > 1 && Math.abs(gesture.dx) > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.25,
    onPanResponderRelease: (_, gesture) => {
      const step = galleryStepForSwipe(gesture.dx, gesture.dy);
      if (step) move(step);
    },
  }), [count, move]);
  const markFailed = (uri: string) => setFailed((previous) => previous.has(uri) ? previous : new Set(previous).add(uri));
  const emptyLabel = images.length ? 'تعذّر تحميل صور الإعلان' : 'لا توجد صور لهذا الإعلان';

  return (
    <View style={styles.gallery}>
      {current ? (
        <View style={[styles.hero, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border, maxHeight: height * 0.52 }]} {...swipe.panHandlers}>
          <Pressable style={styles.heroTap} accessibilityLabel={`${controlsLabel}، عرض صور ${title} بملء الشاشة`} onPress={() => setFullscreen(true)}>
            <AppImage uri={current} style={styles.image} resizeMode="contain" onError={() => markFailed(current)} />
          </Pressable>
          <View style={styles.heroControls} pointerEvents="box-none">
            <Pressable accessibilityLabel="عرض الصور بملء الشاشة" onPress={() => setFullscreen(true)} style={[styles.control, { backgroundColor: colors.mediaCounterOverlay }]}>
              <AppIcon name="image" size={20} color={colors.white} />
            </Pressable>
            <Text accessibilityLiveRegion="polite" style={[styles.counter, { backgroundColor: colors.mediaCounterOverlay, color: colors.white }]}>{controlsLabel}</Text>
          </View>
        </View>
      ) : (
        <View style={[styles.empty, { backgroundColor: tone.bg }]}>
          <AppIcon name="image" size={32} color={tone.fg} />
          <Text strong size={14} style={{ color: lightColors.ink }}>{emptyLabel}</Text>
        </View>
      )}
      {count > 1 ? (
        <View style={styles.thumbsRow}>
          <Arrow direction="back" colors={colors} disabled={index === 0} onPress={() => move(-1)} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.thumbsRail} contentContainerStyle={styles.thumbs}>
            {available.map((uri, position) => (
              <Pressable key={uri} accessibilityLabel={`عرض الصورة ${position + 1} من ${count}`} accessibilityState={{ selected: index === position }}
                onPress={() => setSelected(uri)} style={[styles.thumb, { backgroundColor: colors.surface, borderColor: index === position ? colors.brandDark : colors.border }]}>
                <AppImage uri={uri} variant="list" style={styles.thumbImage} resizeMode="cover" />
              </Pressable>
            ))}
          </ScrollView>
          <Arrow direction="forward" colors={colors} disabled={index === count - 1} onPress={() => move(1)} />
        </View>
      ) : null}
      <Modal visible={fullscreen} animationType="fade" onRequestClose={() => setFullscreen(false)}>
        <SafeAreaView accessibilityViewIsModal style={[styles.modal, { backgroundColor: colors.fullscreenBackdrop }]}>
          <View style={styles.modalBar}>
            <Pressable accessibilityLabel="إغلاق معرض الصور" onPress={() => setFullscreen(false)} style={[styles.control, { backgroundColor: colors.mediaCloseOverlay }]}>
              <AppIcon name="close" size={24} color={colors.white} />
            </Pressable>
            <Text strong numberOfLines={2} style={[styles.modalTitle, { color: colors.white }]}>{title}</Text>
          </View>
          <View style={styles.fullImage} {...swipe.panHandlers}>
            {current ? <AppImage uri={current} style={styles.image} resizeMode="contain" accessibilityLabel={`${title}، ${controlsLabel}`} onError={() => markFailed(current)} /> : (
              <Text strong style={{ color: colors.white }}>{emptyLabel}</Text>
            )}
          </View>
          {current ? <View style={styles.modalBar}>
            <Arrow direction="back" colors={colors} fullscreen disabled={index === 0} onPress={() => move(-1)} />
            <Text accessibilityLiveRegion="polite" style={[styles.modalCount, { color: colors.white }]}>{controlsLabel}</Text>
            <Arrow direction="forward" colors={colors} fullscreen disabled={index === count - 1} onPress={() => move(1)} />
          </View> : null}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

function Arrow({ direction, colors, fullscreen, disabled, onPress }: { direction: 'back' | 'forward'; colors: ColorPalette; fullscreen?: boolean; disabled: boolean; onPress: () => void }) {
  return <Pressable accessibilityLabel={direction === 'back' ? 'الصورة السابقة' : 'الصورة التالية'} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={[styles.control, { backgroundColor: fullscreen ? colors.mediaCloseOverlay : colors.surfaceSecondary }, disabled && styles.disabled]}>
    <AppIcon name={direction} size={22} color={fullscreen ? colors.white : colors.ink} />
  </Pressable>;
}

const styles = StyleSheet.create({
  gallery: { direction: 'rtl', gap: spacing.sm },
  hero: { aspectRatio: 1.22, minHeight: 156, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.hero, overflow: 'hidden' },
  heroTap: { flex: 1 },
  image: { width: '100%', height: '100%' },
  heroControls: { position: 'absolute', bottom: spacing.md, start: spacing.md, end: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  control: { width: 44, height: 44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  counter: { borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, overflow: 'hidden' },
  thumbsRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  thumbsRail: { flex: 1, minWidth: 0 },
  thumbs: { flexDirection: 'row', gap: spacing.xs, padding: spacing.xxs },
  thumb: { width: 56, height: 56, borderRadius: radius.md, borderWidth: 2, padding: 2 },
  thumbImage: { width: '100%', height: '100%', borderRadius: radius.sm },
  empty: { minHeight: 176, borderRadius: radius.hero, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg },
  modal: { flex: 1, direction: 'rtl' },
  modalBar: { flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: spacing.lg },
  modalTitle: { flex: 1 },
  modalCount: { flex: 1, textAlign: 'center' },
  fullImage: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  disabled: { opacity: 0.45 },
});
