import { describe, expect, it } from 'vitest';
import { resolvePublicProfileAdsRetry } from '../public-profile-ads-retry';

// شاشة الملف العام app/profile/[id].tsx: بعد فشل الجلب الأول للإعلانات تبقى
// adsPage=1 وadsPages=1 فيعود loadMoreAds فورًا دون طلب، فيصبح زر «إعادة المحاولة»
// ميتًا. القرار الصحيح: لا عناصر محمّلة => إعادة تحميل الملف كله؛ وإلا => الصفحة التالية.
describe('resolvePublicProfileAdsRetry', () => {
  it('reloads the whole profile when the first ads fetch failed (nothing loaded)', () => {
    expect(resolvePublicProfileAdsRetry(0)).toBe('reload-profile');
  });

  it('loads the next page when a later page failed after a successful first page', () => {
    expect(resolvePublicProfileAdsRetry(12)).toBe('load-next-page');
    expect(resolvePublicProfileAdsRetry(1)).toBe('load-next-page');
  });
});
