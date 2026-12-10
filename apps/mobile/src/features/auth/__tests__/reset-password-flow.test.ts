import { describe, expect, it } from 'vitest';
import { checkResetPasswordInput, shouldOfferNewResetLink } from '../reset-password-flow';

describe('checkResetPasswordInput', () => {
  it('يرفض رمزًا فارغًا', () => {
    const result = checkResetPasswordInput({ token: '  ', password: 'password-1Aa', confirm: 'password-1Aa' });
    expect(result).toEqual({ ok: false, message: 'أدخل رمز الاستعادة الموجود في الرابط.' });
  });

  it('يرفض كلمة مرور لا تطابق السياسة', () => {
    const result = checkResetPasswordInput({ token: 'tok', password: '123', confirm: '123' });
    expect(result.ok).toBe(false);
  });

  it('يرفض عدم تطابق كلمتي المرور', () => {
    const result = checkResetPasswordInput({ token: 'tok', password: 'password-1Aa', confirm: 'password-1Ab' });
    expect(result).toEqual({ ok: false, message: 'كلمتا المرور غير متطابقتين.' });
  });

  it('يقبل إدخالًا صالحًا', () => {
    expect(checkResetPasswordInput({ token: 'tok', password: 'password-1Aa', confirm: 'password-1Aa' }).ok).toBe(true);
  });
});

describe('shouldOfferNewResetLink', () => {
  it('لا يعرض «طلب رابط جديد» لخطأ تحقق محلي حتى مع وجود رمز في الرابط', () => {
    // الانحدار: عدم تطابق كلمتي المرور كان يُظهر زر طلب رابط جديد عندما يحمل
    // الرابط رمزًا، رغم أن المشكلة محلية ولا علاقة للرمز بها.
    expect(shouldOfferNewResetLink(true, 'local')).toBe(false);
  });

  it('يعرض الزر لخطأ من الخادم عند وجود رمز في الرابط', () => {
    expect(shouldOfferNewResetLink(true, 'server')).toBe(true);
  });

  it('لا يعرض الزر دون رمز في الرابط حتى لخطأ خادم', () => {
    expect(shouldOfferNewResetLink(false, 'server')).toBe(false);
  });

  it('لا يعرض الزر بلا خطأ', () => {
    expect(shouldOfferNewResetLink(true, null)).toBe(false);
  });
});
