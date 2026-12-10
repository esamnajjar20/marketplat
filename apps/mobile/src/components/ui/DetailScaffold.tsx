import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { BlurView } from 'expo-blur';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppHeader } from './AppHeader';
import { ErrorState, LoadingState } from './Feedback';
import { ScreenFrame } from './ScreenFrame';
import { useUIStyles } from './styles';

export function DetailScaffold({
  title,
  right,
  loading,
  loadingMessage = 'جاري التحميل…',
  error,
  errorRetryable = true,
  onRetry,
  footer,
  footerBlur = false,
  children,
}: {
  title: string;
  right?: ReactNode;
  loading?: boolean;
  loadingMessage?: string;
  error?: string | null;
  /** مرّر false لخطأ دائم (مثل 404) حتى لا يظهر زر «إعادة المحاولة» الذي لا ينفع. */
  errorRetryable?: boolean;
  onRetry?: () => void;
  /** شريط إجراءات ثابت أسفل الشاشة (CTA رئيسي) */
  footer?: ReactNode;
  /** يعرض الشريط فوق المحتوى بخلفية ضبابية حقيقية (expo-blur) بدل سطح معتم. */
  footerBlur?: boolean;
  children?: ReactNode;
}) {
  const s = useUIStyles();
  const { isDark } = useAppTheme();
  const [footerHeight, setFooterHeight] = useState(0);
  const onFooterLayout = (event: LayoutChangeEvent) => {
    const height = Math.ceil(event.nativeEvent.layout.height);
    if (height > 0 && height !== footerHeight) setFooterHeight(height);
  };
  return (
    <ScreenFrame>
      <AppHeader title={title} right={right} />
      {loading ? (
        <LoadingState message={loadingMessage} />
      ) : error ? (
        <ErrorState description={error} onAction={errorRetryable ? onRetry : undefined} />
      ) : footerBlur && footer ? (
        <View style={localStyles.footerHost}>
          <ScrollView
            contentContainerStyle={[s.detailContent, { paddingBottom: footerHeight > 0 ? footerHeight : 96 }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>
          <View style={localStyles.footerOverlay} onLayout={onFooterLayout}>
            <BlurView intensity={70} tint={isDark ? 'dark' : 'light'} style={[s.detailFooter, localStyles.footerBlur]}>
              {footer}
            </BlurView>
          </View>
        </View>
      ) : (
        <>
          <ScrollView
            contentContainerStyle={s.detailContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>
          {footer ? <View style={s.detailFooter}>{footer}</View> : null}
        </>
      )}
    </ScreenFrame>
  );
}

const localStyles = StyleSheet.create({
  footerHost: { flex: 1 },
  footerOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  footerBlur: { backgroundColor: 'transparent' },
});
