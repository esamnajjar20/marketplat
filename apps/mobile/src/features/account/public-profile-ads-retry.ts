/**
 * قرار زر «إعادة المحاولة» في تبويب إعلانات الملف العام (app/profile/[id].tsx).
 *
 * فشل الجلب الأول للإعلانات يترك القيم الابتدائية adsPage=1 وadsPages=1 دون أي
 * عناصر، فيتحقق شرط loadMoreAds المبكر (page >= totalPages) ويعود فورًا دون طلب،
 * فيصبح الزر ميتًا. لذلك: لا عناصر محمّلة => أعد تحميل الملف كله (الجلب الأول)،
 * ومع وجود عناصر => الفشل كان في صفحة لاحقة فاطلب الصفحة التالية.
 */
export type PublicProfileAdsRetry = 'reload-profile' | 'load-next-page';

export function resolvePublicProfileAdsRetry(loadedCount: number): PublicProfileAdsRetry {
  return loadedCount > 0 ? 'load-next-page' : 'reload-profile';
}
