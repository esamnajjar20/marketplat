# نتائج فحص الشبكة الضعيفة (Weak Network Findings) — 2026-12-06

فحص live للصفحة الرئيسية (بدون تسجيل دخول) على
https://marketplat.esamnajjar6.workers.dev — قراءة فقط، بدون أي تعديل على
الإنتاج. تعذّر تطبيق network throttle حقيقي في المتصفح السحابي، لذلك
الأرقام أدناه **قياسات فعلية** للأحجام والأوقات، والتقديرات لـ 3G/2G
معلَّمة كتقديرات.

## القياسات الفعلية (الصفحة الرئيسية)

| المقياس | القيمة |
|---|---|
| HTML | 24 KB brotli (271 KB raw)، TTFB ‏0.17s، HTTP/2، `Cache-Control: no-store` |
| الطلبات الإجمالية عند التحميل | 114 request |
| ملفات JS | 96 chunk، ‏256 KB transferred / ‏2.28 MB decoded |
| أكبر الملفات | 55 KB، 45 KB، 41 KB (polyfills)، 27 KB CSS |
| FCP | 1.45s (المتصفح أبلغ عن اتصال `3g` وقتها) |
| DOMContentLoaded | 1.4s |
| Full load | 6.8s |
| الصور | 11 صورة، 10 منها lazy، صورة واحدة فقط بالعرض الأول |
| Service Worker | `sw.js` مسجّل، حجمه 168 KB (تحميل لمرة واحدة) |
| الكاش الثابت | `public, max-age=31536000, immutable` للأصول الثابتة (ممتاز) |
| PWA | web manifest موجود |

## التقدير (ليس قياسًا)

- ~290 KB first-load على 3G (~1.6 Mbps، RTT ‏150ms) ≈ **4–7 ثوانٍ للتفاعل**.
- على 2G (~50 KB/s) ≈ **8–15 ثانية**، مع تكلفة parsing لـ 2.28 MB JS على
  هاتف رخيص.

## الحكم

مقبول على 3G، ضعيف على 2G والخطوط السيئة جدًا. السيرفر والكاش ممتازان؛
المشكلة في **حجم JS وعدد الطلبات** وليس الصور.

## ما وُجد سليمًا أثناء التحقق من الكود

- بطاقات القوائم (`MarketCard`, `AdListItem`, `StoreCard`) تستخدم
  `next/image` مع `fill` داخل حاويات `aspect-ratio` أو أبعاد ثابتة،
  فلا يوجد layout shift رغم غياب `width/height` attributes في الـHTML
  الناتج (سلوك `fill` الطبيعي).
- `CloudinaryImage` يفرض `width/height` على كل استخداماته غير الـfill
  (بما فيها مسار `<img>` للـblob/data).
- `FeaturedCarousel` يمرّر `priority` لأول شريحة.
- `SafeImage` يتعامل مع فشل التحميل بـplaceholder ويحترم data-saver.
- الـbrowserslist حديث أصلًا (chrome/edge/firefox >= 92، safari/iOS >= 15.4)؛
  ملف الـpolyfills ‏(40 KB) هو baseline ثابت من Next.js 15.5، وتضييق
  الـbrowserslist أكثر لن يوفّر شيئًا يُذكر — **ليس مكسبًا سهلًا**.

## ما غيّره هذا الـPR (WEAK-NET-IMAGES-01)

`priority` (تحميل eager + `fetchpriority=high`) للصورة الأولى المرئية في:

- أول بطاقة بمسار «مخصص لك / رائج الآن» في الرئيسية (`ForYouMixedSection`).
- أول نتيجة في `/ads` (عرض grid عبر `SearchResults` وعرض list عبر
  `AdListItem` — prop جديد).
- أول بطاقة في `/products` (`ProductsGrid`) و`/services`
  (`ServiceListingsGrid`) و`/stores` (`StoresGrid` + prop جديد
  بـ`StoreCard` على صورة الغلاف).

## ما يبقى (مقترحات مرتبة، تحتاج موافقة)

1. **تقليل حجم JS**: 96 chunk بـ2.28 MB decoded هو العامل الأكبر. يبدأ
   بتقرير bundle عبر `frontend/scripts/bundle-report.mts` الموجود مسبقًا
   (يحتاج build محلي — لم يُسمح به في هذا الـPR).
2. تقليل عدد الطلبات (114) عبر دمج الـchunks الصغيرة.
3. مراجعة حجم `sw.js` ‏(168 KB).
4. إضافة `width/height` للصور الخام خارج `CloudinaryImage` إن ظهرت
   (messages, previews) — خارج نطاق القوائم الرئيسية.
5. البناء على `WEAK-NET-FIXES-AR.md` السابق (adaptive upload, SW cache).
