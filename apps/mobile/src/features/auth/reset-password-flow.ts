import { getPasswordPolicyError } from '@marketplat/contracts';

/** مصدر رسالة الخطأ في شاشة تعيين كلمة المرور: تحقق محلي أم ردّ الخادم. */
export type ResetPasswordErrorOrigin = 'local' | 'server';

/**
 * يقرر هل يُعرض زر «طلب رابط جديد». الزر مخصص لأخطاء الرمز من الخادم
 * (رابط منتهٍ أو غير صالح) عندما جاء الرمز من الرابط؛ أخطاء التحقق المحلية
 * مثل عدم تطابق كلمتي المرور لا علاقة لها بالرابط فلا يجوز أن تعرضه.
 */
export function shouldOfferNewResetLink(hasLinkToken: boolean, origin: ResetPasswordErrorOrigin | null): boolean {
  return hasLinkToken && origin === 'server';
}

export type ResetPasswordLocalCheck = { ok: true } | { ok: false; message: string };

/** التحقق المحلي قبل الإرسال: وجود الرمز، سياسة كلمة المرور، ثم تطابق التأكيد. */
export function checkResetPasswordInput(input: { token: string; password: string; confirm: string }): ResetPasswordLocalCheck {
  if (!input.token.trim()) {
    return { ok: false, message: 'أدخل رمز الاستعادة الموجود في الرابط.' };
  }
  const policyError = getPasswordPolicyError(input.password);
  if (policyError) {
    return { ok: false, message: policyError };
  }
  if (input.password !== input.confirm) {
    return { ok: false, message: 'كلمتا المرور غير متطابقتين.' };
  }
  return { ok: true };
}
