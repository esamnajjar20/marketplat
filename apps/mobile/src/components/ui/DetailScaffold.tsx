import { type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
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
  children?: ReactNode;
}) {
  const s = useUIStyles();
  return (
    <ScreenFrame>
      <AppHeader title={title} right={right} />
      {loading ? (
        <LoadingState message={loadingMessage} />
      ) : error ? (
        <ErrorState description={error} onAction={errorRetryable ? onRetry : undefined} />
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
