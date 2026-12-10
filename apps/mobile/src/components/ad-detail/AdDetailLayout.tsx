import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { BlurTargetView, BlurView } from 'expo-blur';
import { AppHeader, ErrorState, LoadingState, ScreenFrame } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { layout, spacing } from '@/theme/tokens';

export function AdDetailLayout({ right, loading, error, onRetry, footer, children }: {
  right?: ReactNode;
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { colors, isDark } = useAppTheme();
  const targetRef = useRef<ComponentRef<typeof View>>(null);
  const [footerHeight, setFooterHeight] = useState(0);
  return (
    <ScreenFrame>
      <AppHeader title="تفاصيل الإعلان" right={right} />
      {loading ? <LoadingState message="جارٍ تحميل تفاصيل الإعلان…" /> : error ? (
        <ErrorState description={error} onAction={onRetry} />
      ) : (
        <View style={styles.frame}>
          <BlurTargetView ref={targetRef} style={styles.frame}>
            <ScrollView
              contentContainerStyle={[styles.content, { paddingBottom: footer ? (footerHeight || 96) + spacing.lg : spacing.xxxl }]}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
          </BlurTargetView>
          {footer ? (
            <View style={styles.overlay} onLayout={({ nativeEvent }) => setFooterHeight(Math.ceil(nativeEvent.layout.height))}>
              <BlurView
                blurTarget={targetRef}
                blurMethod={Platform.OS === 'android' ? 'dimezisBlurViewSdk31Plus' : undefined}
                intensity={70}
                tint={isDark ? 'dark' : 'light'}
                style={[styles.footer, { borderColor: colors.border }]}
              >
                {footer}
              </BlurView>
            </View>
          ) : null}
        </View>
      )}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, minHeight: 0 },
  content: { direction: 'rtl', gap: spacing.lg, paddingHorizontal: layout.pageHorizontal, paddingTop: spacing.sm },
  overlay: { position: 'absolute', start: 0, end: 0, bottom: 0 },
  footer: { overflow: 'hidden', paddingVertical: spacing.md, paddingHorizontal: layout.pageHorizontal, borderTopWidth: StyleSheet.hairlineWidth, gap: spacing.sm },
});
