# تقرير إغلاق الأعمال المتبقية — Go Worker وMarketPlat

## ما أُنجز في هذه الدفعة

1. أضيف اختبار تكامل PostgreSQL لفهرس Co-view في `internal/recommendationindex/index_integration_test.go`.
   - يطبق ترحيل `20261130170000_recommendation_item_affinity_projection` في مخطط معزول.
   - يتحقق من وجود علاقتين اتجاهيتين لعنصرين ظهرا في جلستين مستقلتين.
   - يتحقق من أن تكرار مشاهدة العنصر داخل الجلسة لا يرفع عدد الجلسات.
   - يتحقق من عدم ظهور علاقة لا يدعمها إلا session واحد.
   - يتحقق من أن الإسقاط لا يحتوي `userId` أو `sessionId`.
   - يشغّل التحديث الثاني لاختبار `REFRESH MATERIALIZED VIEW CONCURRENTLY`.

2. أضيف اختبار تكامل PostgreSQL لفهرس البحث في `internal/searchindex/index_integration_test.go`.
   - يطبق ترحيل فهرس اقتراحات الكتالوج وترحيل اتجاهات البحث.
   - يتحقق من اقتراحات المنتجات والمتاجر والفئات النشطة فقط.
   - يتحقق من شرط خمس جلسات متميزة، لا خمس عمليات بحث من جلسة واحدة.
   - يتحقق من تحديث الإسقاطين معًا ومن نجاح التحديث المتزامن اللاحق.

3. عُززت خصوصية اتجاهات البحث بترحيل جديد:
   `20261130190000_harden_search_trend_privacy`.
   - يستبعد البريد الإلكتروني والروابط والمحارف التحكمية.
   - يستبعد أي عبارة تحتوي سبعة أرقام أو أكثر، حتى إن كانت الأرقام ضمن نص عادي.
   - يطبع الأرقام العربية `٠١٢٣٤٥٦٧٨٩` والفارسية/الهندية الشرقية `۰۱۲۳۴۵۶۷۸۹` قبل فحصها.
   - يعيد بناء الإسقاط من `analytics_events`، وهي مصدر البيانات الأصلي.

4. وسّعنا اختبار تكامل Go في `.github/workflows/ci.yml` ليشمل:
   - `internal/activitybuffer`
   - `internal/outboxworker`
   - `internal/searchindex`
   - `internal/recommendationindex`

5. أضيفت تعليمات تشغيل اختبارات التكامل إلى `apps/go-worker/README.md` وتحديث `.env.example`.

## نتائج التحقق الممكنة محليًا

| الفحص | النتيجة |
|---|---|
| `go test ./...` | نجح لجميع حزم Go الأربعين |
| Race للحزم المعدلة (`searchindex`, `recommendationindex`, `webhookdelivery`, `cmd/server`) | نجح |
| `go vet ./...` | نجح |
| `gofmt` | لا توجد ملفات غير منسقة |
| بناء اختبارات التكامل بعلامة `integration` | نجح التجميع |
| `verify-workspace.mts` | نجح فحص بنية المستودع |
| `verify-prisma-layout.mts` | نجح الفحص الساكن لتخطيط Prisma |
| صياغة TypeScript للملفات المعدلة | نجح تحويل 18 ملفًا؛ هذا ليس فحص أنواع |
| صياغة YAML لملف CI | سليمة |

### قيود يجب عدم إخفائها

- بيئة العمل تحتوي Go 1.23.2 ولا تستطيع تنزيل toolchain `go1.27.4` بسبب انقطاع الوصول إلى `proxy.golang.org`.
- لا تتوفر نسخة pgx الحقيقية. لذلك شُغلت اختبارات Go العادية و`go vet` باستخدام بديل محلي مؤقت compile-only لمشغل `pgx`؛ هذا لا يثبت الاتصال بـ PostgreSQL ولا يُستخدم داخل المشروع أو حزمة ZIP.
- جرى تجميع اختبارات التكامل فقط؛ لم تُنفذ فعليًا لعدم توفر PostgreSQL أو Redis محليين.
- اجتازت Race الاختبارات المستهدفة للحزم التي تأثرت بهذه الدفعة. محاولة Race الكاملة لكل الحزم تجاوزت حد التنفيذ المحلي، لذلك لا أسجلها كنتيجة نجاح كاملة.
- لا تتوفر `node_modules` ولا pnpm؛ لم ينفذ TypeScript Type Check أو Jest أو Prisma Client Generate أو `prisma migrate deploy` على قاعدة حقيقية.
- لم يتم اختبار تسليم Webhooks مع مستقبل خارجي أو إزالة وسائط من Cloudinary فعلية.

## الترحيلات المطلوبة

تأكد من تطبيق الترحيلات التالية بالترتيب من خلال `prisma migrate deploy`:

- `20261130130000_search_query_trends_projection`
- `20261130150000_add_webhook_delivery_queue`
- `20261130170000_recommendation_item_affinity_projection`
- `20261130190000_harden_search_trend_privacy`

ويجب أن تكون ترحيلات Outbox السابقة في مجلد migrations أيضًا:

- `20261129190000_outbox_notification_fanout_retries`
- `20261129200000_outbox_fanout_reliability`

`prisma migrate deploy` يطبقها وفق ترتيب الأسماء ويجب تشغيله من بيئة API ذات وصول مباشر إلى قاعدة البيانات.

## متطلبات الإغلاق قبل الإنتاج

1. تشغيل GitHub Actions على Go 1.27.4، والتأكد من نجاح build وunit/race/vet.
2. تشغيل `go-worker-integration` على PostgreSQL وRedis الفعليين؛ الاختبارات الجديدة ستطبق ترحيلات البحث والتوصيات في مخططات مؤقتة.
3. تشغيل CI الخاص بالـ API، وبالأخص Prisma Generate/Migrate وTypeScript Type Check وJest.
4. اختبار Staging للمسارات الجديدة: Webhook receiver مع تحقق HMAC/Idempotency، استيراد/تصدير CSV، تحديث فهرس البحث، تحديث Co-view، واستعادة المهام.
5. عدم تفعيل `RECOMMENDATIONS_COVIEW_ENABLED=true` قبل نجاح أول تحديث وظهور `fresh: true`.

هذه الدفعة تغلق فجوات الاختبار والتوثيق التي يمكن تنفيذها دون خدمات خارجية، لكنها لا تدعي نجاح فحوص قاعدة بيانات أو خدمات حقيقية لم تتوفر في بيئة التنفيذ.
