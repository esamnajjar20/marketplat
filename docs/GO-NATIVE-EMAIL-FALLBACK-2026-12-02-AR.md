# نقل Email Fallback إلى Go — 2 ديسمبر 2026

## النتيجة

أضيف مسار اختياري يعالج Go من خلاله رسائل البريد البديلة للإشعارات غير المقروءة، دون استدعاء Express adapter في المسار الأصلي. يبقى مسار Express موجودًا ويُستخدم تلقائيًا إذا غابت متطلبات التهيئة الاختيارية أو لم يكن مزود البريد/الجداول جاهزًا. لا يؤدي غياب إعدادات native الاختيارية إلى إيقاف عامل Go؛ يسجل سبب تعطيل المسار ويعود إلى Express.

**المفتاح الافتراضي متوقف**: `GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED=false`. لم يتم تغيير إعدادات أي خدمة إنتاجية ولم تُطبّق migration على قاعدة حقيقية.

## ما انتقل إلى Go

عند تفعيل المسار الأصلي، ينفذ Go الخطوات التالية:

1. يقرأ البريد وحالة التحقق والتفعيل وتفضيلات الإشعارات من `users`.
2. يشترط أن يكون الحساب فعالًا، والبريد مؤكدًا، وأن تكون `notificationPreferences.emailFallback === true` تحديدًا.
3. يطبق ساعات الهدوء والمنطقة الزمنية الخاصة بالمستخدم، مع حد أقصى لتأجيلين وإضافة jitter كما في مسار API.
4. يفحص مفتاح `presence:<userId>` في Redis المخصص للحضور. عند تعذر Redis يتصرف مثل API ويكمل باعتبار المستخدم غير متصل.
5. يجلب الإشعارات المؤهلة غير المقروءة من آخر 24 ساعة، وبحد أقصى خمسة عناصر في الرسالة، مع حساب العدد الإجمالي.
6. يطبق مهلة إرسال لكل مستخدم عبر جدول PostgreSQL ذري، مع مطالبة مؤقتة تنتهي بعد دقيقتين إذا انهار العامل أثناء المعالجة.
7. ينشئ HTML آمنًا مع escaping لمحتوى المستخدم وروابط الواجهة، ثم يُدخل الرسالة مشفرة بـ AES-256-GCM في `email_outbox`.
8. يستخدم مفتاح idempotency مطابقًا لعقد API الحالي، لمنع إدراج الرسالة نفسها مرتين عند إعادة المحاولة. كما أن نص وHTML قالب الرسالة مطابقان بايتًا ببايت لقالب Express؛ أضيف اختبار انحدار لهذا التطابق لتفادي ازدواج الرسالة عند تداخل نسخ النشر.

لا ينشئ هذا التغيير اتصال PostgreSQL جديدًا أو pool إضافيًا؛ يستخدم `s.db` الحالي. يضيف فقط اتصال Redis محدودًا للحضور عند تهيئة `REDIS_PRESENCE_URL`.

## الملفات الرئيسية

- `apps/go-worker/internal/notificationqueue/email_fallback.go` — منطق الأهلية والحضور والمهلة وتجميع الرسالة والإدراج.
- `apps/go-worker/internal/notificationqueue/worker.go` — اختيار المسار الأصلي أو Express callback، ومشاركة منطق ساعات الهدوء.
- `apps/go-worker/internal/emailoutbox/worker.go` — واجهة إدراج عامة مشفرة في Outbox مع idempotency متوافق مع API.
- `apps/go-worker/internal/rediswire/client.go` — إعداد Redis للحضور دون افتراض أن Redis الخاص بالـ buffers أو cache يحتوي المفاتيح نفسها.
- `apps/go-worker/cmd/server/config.go` و`workers.go` و`handlers_health.go` — التحقق من المتطلبات، fallback عند غياب schema/provider، وإظهار حالة `notificationQueue` و`nativeEmailFallback` في `/readyz`.
- `apps/api/prisma/migrations/20261202210000_go_native_email_fallback/migration.sql` — جدول مهلة الإرسال ومطالبة المعالجة.
- `apps/api/prisma/schema.prisma` — تعريف الجدول والعلاقة مع المستخدم.
- `apps/api/scripts/verify-backup-restore.sh` — إضافة الجدول إلى قائمة العلاقات المطلوبة في اختبار استعادة النسخ الاحتياطية.

## إعدادات التفعيل

على خدمة Go فقط، بعد تجهيز المتطلبات:

```env
GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true
GO_WORKER_EMAIL_OUTBOX_ENABLED=true
GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED=true
EMAIL_OUTBOX_ENCRYPTION_KEY=<نفس مفتاح base64url بطول 32 بايت على API وGo>
REDIS_PRESENCE_URL=<نفس عنوان Redis_Presence المستخدم في API>
FRONTEND_URL=https://<نطاق الواجهة>
NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES=60
```

يمكن استخدام `GO_WORKER_PRESENCE_REDIS_URL` بدل `REDIS_PRESENCE_URL` إذا كانت بيئة Go تحتاج اسمًا منفصلًا. يلزم أيضًا إعداد مزود البريد في Go (Gmail OAuth أو Resend أو SMTP) وإبقاء `GO_WORKER_API_URL` و`GO_WORKER_TOKEN` مضبوطين لأن بقية مسارات طابور الإشعارات ما زالت تستخدم واجهات API عند الحاجة.

على API، فعّل `EMAIL_OUTBOX_ENABLED=true` مع `EMAIL_OUTBOX_ENCRYPTION_KEY` نفسه ومزود بريد مكتمل، وأبقِ `GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true` بعد تطبيق migrations ونشر المسارات. يجب أن يشير API وGo إلى قاعدة البيانات نفسها وأن يشتركا في `GO_WORKER_TOKEN` ومفتاح تشفير البريد. هذا يجعل أي مسار Express احتياطي يكتب إلى Outbox نفسه بدل الإرسال المباشر، ويسمح بمفتاح idempotency موحّد.

## خطوات التطبيق الآمنة

من جذر المستودع:

```bash
cd apps/api
pnpm exec prisma migrate deploy
pnpm exec prisma generate
```

بعد تطبيق migration ونشر نسخة Go الجديدة، ابدأ أولًا مع `GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED=false`. فعّل Outbox على API وGo، واضبط `GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true` على الاثنين، ثم تحقق من `/readyz`؛ يجب أن تظهر `notificationQueue: ready` و`emailOutbox: ready`. بعد ذلك فعّل المفتاح الأصلي على Go فقط وراجع سجل التشغيل الذي يفيد بأن Go تجاوز Express email-fallback callback. عند غياب migration أو إعداد المزود، يبقى Express callback هو المسار الاحتياطي. إذا كان مفتاح تشفير Outbox مفقودًا مع تفعيل `GO_WORKER_EMAIL_OUTBOX_ENABLED` نفسه، فهذا خطأ في تهيئة Outbox القائمة ويظل سببًا لفشل الإعداد بدل تعطيل هذا المفتاح بصمت.

## ما لم أنقله في هذه الدفعة

### تنفيذ البحث الموحد

لم أنقل استعلام البحث الفعلي من `apps/api/src/modules/discovery/search/search.repository.ts`. يعتمد الاستعلام على union لعدة أنواع من الكيانات، وفلاتر وتصنيف وترتيب ومسافة جغرافية وعدّ إجمالي وفهارس PostgreSQL. نقله إلى Go مع إبقاء SQL نفسه لن ينقل عبء التنفيذ من PostgreSQL، وقد يضيف hop شبكيًا فقط. نحتاج أولًا قياس زمن الاستعلام وتحديد إن كان الاختناق في SQL أو في طبقة API/التنسيق.

فهرس الاقتراحات وعبارات البحث المادية الموجود في Go بقي كما هو.

### الترتيب النهائي للتوصيات وHome Feed

لم أستبدل ترتيب التوصيات داخل Express. ما زال يعتمد على إشارات متعددة واستبعادات وتخصيص حسب المدينة والتصنيف والمتابعة وملء النتائج. لا توجد حاليًا مجموعة اختبارات parity كافية تثبت تطابق النتائج بين Node وGo. الموجود في Go هو فهرس Co-view، ويبقى ترتيب النتائج النهائي في Express حتى تجهيز اختبارات مقارنة على لقطات بيانات ثابتة.

## التحقق المنفذ وحدوده

- `gofmt` على كل ملفات Go المعدلة.
- `go test ./...` نجح لجميع حزم Go في نسخة اختبار مؤقتة متوافقة مع Go 1.23.2.
- `go vet ./...` نجح في نسخة الاختبار المؤقتة نفسها.
- أضيفت اختبارات لوضع تفضيل البريد، وحدّ العناصر، وعزل HTML، والتطابق البايتّي لقالب البريد مع Express، وساعات الهدوء والمنطقة الزمنية، وقواعد الوقت، ومتطلبات إعدادات native fallback، ظهور حالة طابور الإشعارات في `/readyz`، وتطابق مفتاح idempotency مع API.
- لم يتغير `go.mod` في المشروع. النسخة المؤقتة فقط خُفّض فيها حد إصدار Go إلى 1.23 واستُبدل pgx بحزمة stub لغرض التجميع؛ لذلك لا تُعد النتيجة إثباتًا لبناء Go 1.27.4 أو تشغيل PostgreSQL حقيقي.
- لم أشغّل Prisma validate/generate أو migration ضد قاعدة بيانات فعلية لعدم وجود `node_modules` أو اتصال قاعدة بيانات في بيئة التنفيذ.
- لم أختبر إرسال بريد حقيقي أو Redis presence حيًا أو سلوك الإنتاج بعد النشر.

**الحالة النهائية:** الكود والاختبارات والتوثيق وmigration موجودة في المستودع، لكن المسار الأصلي غير مفعّل حتى تُطبّق migration وتُضبط المتغيرات ويُختبر على بيئة staging.
