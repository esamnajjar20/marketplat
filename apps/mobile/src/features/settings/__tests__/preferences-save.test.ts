import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFS,
  QUIET_HOURS_INVALID_MESSAGE,
  precheckPreferencesSave,
  type Preferences,
} from '../preferences';

const base: Preferences = { ...DEFAULT_PREFS };

describe('precheckPreferencesSave', () => {
  it('يرفض وقتًا غير صالح عند تفعيل ساعات الهدوء ويعيد رسالة خطأ مع مسح رسالة النجاح', () => {
    const result = precheckPreferencesSave({
      ...base,
      quietHoursEnabled: true,
      quietHoursStart: '99:99',
      quietHoursEnd: '22:00',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // الانحدار: رسالة «تم حفظ تفضيلات الإشعارات.» من حفظ سابق كانت تبقى ظاهرة
    // إلى جانب خطأ التحقق؛ الحمولة هنا تفرض مسحها.
    expect(result.feedback.saveError).toBe(QUIET_HOURS_INVALID_MESSAGE);
    expect(result.feedback.saveMessage).toBe('');
  });

  it('يقبل وقتًا مكتوبًا بأرقام عربية بعد التوحيد', () => {
    const result = precheckPreferencesSave({
      ...base,
      quietHoursEnabled: true,
      quietHoursStart: '٢٢٠٠',
      quietHoursEnd: '07:30',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.quietHoursStart).toBe('22:00');
    expect(result.payload.quietHoursEnd).toBe('07:30');
  });

  it('يرسل قيمًا افتراضية صالحة عند إيقاف ساعات الهدوء حتى لو وُرثت قيم غير صالحة', () => {
    const result = precheckPreferencesSave({
      ...base,
      quietHoursEnabled: false,
      quietHoursStart: 'abc',
      quietHoursEnd: '',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.quietHoursStart).toBe(DEFAULT_PREFS.quietHoursStart);
    expect(result.payload.quietHoursEnd).toBe(DEFAULT_PREFS.quietHoursEnd);
  });
});
