import { AccountSecuritySection } from '@/components/ui/AccountSecuritySection';
import { ChangePasswordForm } from '@/features/account/ChangePasswordForm';
import { Notice, PageShell } from '@/components/ui';
import { spacing } from '@/theme/tokens';
import { View } from 'react-native';

/** Security hub: password management and active-session controls. */
export default function SecurityScreen() {
  return (
    <PageShell title="أمان الحساب">
      <View style={{ gap: spacing.md }}>
        <Notice tone="info">تغيير كلمة المرور ينهي الجلسات الحالية ويطلب منك تسجيل الدخول من جديد.</Notice>
        <ChangePasswordForm />
        <AccountSecuritySection />
      </View>
    </PageShell>
  );
}
