# تحليل الحزمة (Bundle Analysis) — 2026-12-06

بعد موافقة المستخدم على build محلي لغرض التحليل فقط (بدون CI ولا نشر).
الأدوات: `npm run build` ثم `npm run perf:bundle-report -- --top=25`
(السكربت الموجود `frontend/scripts/bundle-report.mts` — أرقام gzip فعلية
من `.next/app-build-manifest.json`).

## النتيجة الكبرى

| الطبقة | الحجم gzip | الميزانية | الحالة |
|---|---|---|---|
| Shared JS (الطبقة المشتركة) | 105.0 KB | 140 KB | ✅ |
| `/` الرئيسية | 224.6 KB (route-own ‏119.6) | 300 KB | ✅ |
| **/register** | **353.5 KB** (own ‏248.4) | 300 KB | ⚠️ |
| **/dashboard** | **348.1 KB** (own ‏243.0) | 300 KB | ⚠️ |
| **/requests/new** | **346.2 KB** (own ‏241.1) | 300 KB | ⚠️ |
| **/notifications** | **344.3 KB** (own ‏239.3) | 300 KB | ⚠️ |
| **/login** | **320.4 KB** (own ‏215.3) | 300 KB | ⚠️ |
| **/reset-password** | **318.9 KB** (own ‏213.8) | 300 KB | ⚠️ |
| **/messages/[id]** | **301.1 KB** (own ‏196.1) | 300 KB | ⚠️ |

74 route بالمجموع، 7 فوق الميزانية. 427 chunk في `.next/static/chunks`.

**الخلاصة المفاجئة:** الرئيسية ليست المشكلة حسب القياس — الصفحات الثقيلة
هي auth و/dashboard و/notifications و/messages.

## السبب الجذري: zod كامل (96 KB gzip) في chunk واحد مشترك

أكبر chunk في التطبيق: `15095-*.js` = **96.4 KB gzip / 474 KB raw** —
محتواه عمليًا مكتبة **zod 4.6.6** كاملة (مفردات "invalid_format"،
"unrecognized_keys"، "draft-2020-12" JSON Schema). يظهر في /register
و/dashboard و/notifications و/requests/new و/reset-password.

**لماذا يدخل كل هذه الصفحات؟** حزمة `packages/contracts`
(`@marketplat/contracts`):
- مبنية **CommonJS** (`"type": "commonjs"`) مع barrel واحد
  `export * from ...` يشمل `./validation` (زود) و`notifications.ts`
  و`domain.ts` — وكلاهما يستورد zod في أول الملف.
- CommonJS لا يخضع لـtree-shaking، فأي `import { anything } from
  '@marketplat/contracts'` يسحب الحزمة كلها مع zod.
- المستوردون الفعليون في الصفحات السبع: `RegisterForm`
  (registerFormSchema)، `LoginForm` (loginFormSchema)،
  `NotificationSettingsForm` (NOTIFICATION_PREFERENCE_DEFAULTS)،
  `lib/notificationMeta.ts` (ثوابت)، `lib/requestFormValidation.ts`،
  `ProductForm`/`AdForm`/`ServiceListingForm` (composer schemas).

ملاحظة: `import type` لا يسحب شيئًا (يُمحى عند الترجمة) — المشكلة فقط
من استيرادات runtime أعلاه.

## الإصلاحات المقترحة مرتبة (كل بند PR منفصل بعد موافقة المستخدم)

1. **فصل zod عن مسار الثوابت في contracts (المكسب الأكبر، ~90+ KB gzip
   من 5+ صفحات):** نقل `NOTIFICATION_PREFERENCE_DEFAULTS/GROUPS`،
   `NOTIFICATION_CATEGORIES`، `NOTIFICATION_TYPE_META`،
   `resolveNotificationTarget`، `canManageRole`، `DOMAIN_STATUS_LABELS`
   إلى modules لا تستورد zod، وفتح subpath exports زود-خالية
   (`@marketplat/contracts/notifications` وغيرها)، وتحويل المستوردات.
   الصفحات التي لا تحتاج schema فعلًا (notifications, dashboard) تتخلص
   من zod فورًا. يحتاج تحقق backend (الحزمة مشتركة).
2. **ESM + `sideEffects: false` لـcontracts:** حل جذري يفعّل
   tree-shaking؛ أكبر هندسيًا ويستحق PR مستقل بعد (1).
3. **تحميل schemas الفورمات عند الإرسال فقط (login/register):**
   `await import('@marketplat/contracts')` داخل submit handler بدل
   الاستيراد الساكن. يحتاج إعادة هيكلة لأن RegisterForm يستعمل
   `safeParse` تزامنيًا أثناء render لحساب حالة الزر المعطّل — لذلك
   لم يُنفَّذ في هذا الـPR.
4. **/messages/[id]:** الـown chunks (page ‏34 KB + 61471 ‏13 KB +
   52285 ‏13 KB + 49938 ‏11 KB) — فحص أعمق لاحقًا.
5. **تقليل عدد الطلبات (114 عند الرئيسية):** دمج الـchunks الصغيرة عبر
   ضبط `experimental.optimizePackageImports` أو splitChunks — بعد (1).

## ما لم يتغير في هذا الـPR

لا تعديل كود — تحليل وتوثيق فقط. `npm run build` محلي استُعمل للقياس
بموافقته، ولم يُنشر أي artifact. الـbrowserslist حديث وملف الـpolyfills
‏(38.5 KB gzip) هو baseline ثابت من Next 15.5 — لا مكسب من تعديله.
