# تقرير توسعة Go Worker — المرحلة الثانية

## ملخص

تضيف هذه المرحلة تكامل Webhooks صادرة، وتوسّع فحوصات Fraud Monitor بإشارتين جديدتين، وتغلق دورة حياة الرفع المباشر المهجور عبر طابور تنظيف Cloudinary الحالي. جميع الميزات اختيارية أو تشخيصية بحسب طبيعتها؛ لا يوجد حظر تلقائي للمستخدمين.

## 1. Outbound Webhooks

- إضافة عامل `internal/webhookdelivery` لإرسال إسقاط محدود من أحداث Outbox المكتملة إلى عنوان HTTPS واحد يحدده مشغّل النشر.
- قائمة الأحداث المسموح بها ثابتة في الكود: `FOLLOWED_ACTIVITY_NOTIFICATION` و`SAVED_SEARCH_MATCH_NOTIFICATION` و`MARKETPLACE_ORDER_NOTIFICATION`.
- لا يرسل العامل `OutboxEvent.payload` الأصلي؛ الرسالة تحتوي معرف الحدث وإصداره ونوعه ومعرف التجميعة ووقت الحدث فقط.
- توقيع HMAC-SHA256 على `timestamp + "." + rawBody` مع ترويسات ثابتة ومفتاح Idempotency.
- تسليم at-least-once مع صفوف دائمة، `SKIP LOCKED`، lease token، 12 محاولة، backoff تصاعدي حتى 6 ساعات، وحالة `DEAD`.
- الاحتفاظ بسجلات التسليم الناجح 30 يومًا؛ لا يجري حذف سجلات `DEAD` تلقائيًا.
- إضافة مقاييس Prometheus ونقطة حالة داخلية محمية بـ `GO_WORKER_TOKEN`، مع 4 لوحات Grafana و3 قواعد تنبيه لطابور Webhooks.
- الميزة معطلة افتراضيًا، وتتطلب `GO_WORKER_WEBHOOK_URL` و`GO_WORKER_WEBHOOK_SECRET` معًا.

الملفات الأساسية:
- `internal/webhookdelivery/worker.go` و`worker_test.go`
- `cmd/server/webhooks.go` وتعديلات `config.go`, `server.go`, `workers.go`, `handlers_health.go`
- `apps/api/prisma/schema.prisma`
- Migration: `20261130150000_add_webhook_delivery_queue`
- دليل العقد: `WEBHOOKS-AR.md`

## 2. Fraud Monitor

إضافة فحصين جديدين، مع إبقاء جميع النتائج تحذيرات مراجعة بشرية:

- `NEW_ACCOUNT_AD_BURST`: حساب عمره أقل من 48 ساعة لديه أربعة إعلانات نشطة أو أكثر أُنشئت خلال آخر 24 ساعة.
- `CONTACT_CLICK_BURST`: مستخدم مسجل لديه 30 نقرة تواصل أو أكثر على 12 إعلانًا مختلفًا على الأقل خلال 15 دقيقة.

الفحوصات لا تنشئ Fraud Signals ولا تعدّل درجات المخاطر ولا توقف الحسابات أو تخفي الإعلانات. تم توحيد SQL وتعريفات العينات في Go وExpress، وتحديث التحقق من شكل التقرير إلى ستة فحوصات، وتحديث readiness ليشمل `ads` و`analytics_events`.

الملفات:
- `internal/fraudmonitor/scan.go` و`scan_test.go`
- `apps/api/src/modules/trust/fraud/fraud-monitor.service.ts`
- `apps/api/src/modules/trust/fraud/fraud-monitor.types.ts`
- `cmd/server/handlers_health.go`

## 3. تنظيف الرفع المباشر المهجور

- بعد مرور 24 ساعة على انتهاء صلاحية Intent غير مستهلك، يتم اختياره ضمن دفعة لا تتجاوز 100 سجل.
- الاختيار يستخدم `FOR UPDATE SKIP LOCKED` وبترتيب زمني ثابت.
- داخل المعاملة نفسها، يُحذف Intent بحالة `PENDING` فقط ويُضاف `publicId` إلى `media_cleanup_jobs`.
- حالات `CONSUMED` لا تدخل هذا المسار.
- بعد ذلك يستخدم عامل Cloudinary الحالي معرفات الأصول الصريحة للحذف؛ لا توجد عملية مسح مجلدات أو حذف شامل.
- نُفذت السياسة نفسها في مسار Go ومسار Express الاحتياطي، مع تنفيذ Sweep واحد لكل تشغيل Express حتى لا تتضاعف كمية الإدخال بين صفحات المعالجة.

الملفات:
- `internal/mediacleanup/cleanup.go` و`cleanup_test.go`
- `apps/api/src/scripts/cleanupMediaAssets.ts`
- Migration `20261130150000_add_webhook_delivery_queue` تضيف فهرس الحالة/الانتهاء.

## مراقبة Webhooks

أُضيفت أربعة Panels إلى `monitoring/grafana-dashboard.json` لعرض Pending وProcessing وDead والوقت الذي مضى على أقدم تسليم منتظر. كما أُضيفت قواعد Prometheus للتنبيه عند تراكم أكثر من 500 تسليم لمدة 10 دقائق، أو تجاوز عمر أقدم تسليم 5 دقائق، أو ظهور أي Dead Letter. لا تعمل هذه المؤشرات إلا عند تفعيل Webhooks وإتاحة جدولها.

## الاختبارات المنفذة

- `go test ./...` نجح لجميع 40 حزمة Go على نسخة اختبار مؤقتة من مصدر Go.
- `go test -race ./...` نجح لجميع الحزم الأربعين.
- `go vet ./...` نجح على النسخة المؤقتة.
- تم التحقق من `gofmt` لجميع ملفات Go.
- تم تحليل صياغة 10 ملفات TypeScript معدلة عبر TypeScript parser.
- تم التحقق من JSON الخاص بلوحة Grafana ومن YAML الخاص بـ 13 قاعدة تنبيه Prometheus.

### حدود التحقق

بيئة الفحص المتاحة تشغّل Go 1.23.2 بينما المشروع يطلب Go 1.27.4، ولا تتوفر فيها حزمة `github.com/jackc/pgx/v5` أو خدمات PostgreSQL/Redis/Cloudinary. لذلك أُجريت اختبارات Go على نسخة مؤقتة تضبط حد الإصدار للاختبار وتستبدل استيراد pgx بحزمة محلية فارغة لغرض التجميع فقط؛ لم يتغير `go.mod` الأصلي ولم يُختبر اتصال PostgreSQL الحقيقي. كذلك لم يُشغّل TypeScript type-check/Jest أو Prisma validate أو Migration على قاعدة حقيقية.

## متطلبات قبل الإنتاج

1. تطبيق `npx prisma migrate deploy` على قاعدة Staging/Production بعد أخذ نسخة احتياطية.
2. توليد Prisma Client من المخطط الجديد وبناء API من الاعتماديات الفعلية.
3. بناء Go باستخدام toolchain المحدد في `go.mod` والاعتمادية الحقيقية `pgx`.
4. تشغيل اختبارات التكامل على PostgreSQL وRedis.
5. لتفعيل Webhooks، ضبط عنوان HTTPS موثوق وسر عشوائي لا يقل عن 32 حرفًا في أسرار النشر. يجب على المستقبِل التحقق من HMAC على raw body وتطبيق Idempotency دائم.
6. اختبار تنظيف الرفع في Staging أولًا ومراجعة إعدادات Cloudinary قبل تفعيل الجدولة.
