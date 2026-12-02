# تنفيذ البنود التسعة لنقل الأعمال الخلفية إلى Go — 2 ديسمبر 2026

## الملخص التنفيذي

تمت إضافة تنفيذ وربط برمجي للبنود التسعة في المشروع، لكن **لا يصح وصف البنود التسعة بأنها مكتملة بالكامل أو مفعّلة في الإنتاج**. النتيجة بعد التعديل:

- **3 بنود مكتملة على مستوى الكود الأساسي**: لقطات إحصائيات الأدمن، أرشفة المحادثات بصورة قابلة للعكس، وتصدير بيانات المستخدم الذاتية.
- **بند واحد جاهز آليًا في المستودع ويحتاج تشغيل GitHub Actions فعليًا**: التحقق من النسخ الاحتياطية بعد الاستعادة.
- **5 بنود منفذة جزئيًا**: استبدال BullMQ، إعادة المهام الفاشلة، محرك التوصيات النهائي، مصالحة العدادات، ودورة حياة الطلبات/الكوبونات.

هذا التفريق مقصود: لا يتم وصف المسار بأنه منقول بالكامل إذا بقيت المعالجة الفعلية في Express، أو بقي إعداد إنتاج افتراضيًا معطّلًا، أو لم يثبت تطابق السلوك.

## تفاصيل البنود التسعة

### 1. استبدال BullMQ لطوابير الإشعارات — منفذ جزئيًا

**ما أضيف:**
- طابور PostgreSQL دائم `go_notification_jobs` مع `SKIP LOCKED` وLeases وRetry وDead Letter.
- جدول أهداف إرسال منفصل `go_notification_delivery_targets` لتقسيم الإرسال حسب الجهاز والقناة.
- عامل Go لإرسال Web Push باستخدام VAPID وFCM، وإزالة الاشتراكات/الأجهزة التي ترجع 404/410.
- المنتج في API يستطيع إدراج أحداث PUSH وEMAIL_FALLBACK في PostgreSQL عبر `goNotificationQueue.ts`.
- مفتاح التفعيل `GO_WORKER_NOTIFICATION_QUEUE_ENABLED` موجود في API وGo، وافتراضيه `false` حتى تطبيق الترحيل وفحص الجاهزية.
- تم تفادي فقدان تأجيل Email Fallback بسبب تعارض مفتاح dedupe مع المهمة المقفلة؛ لكل جيل تأجيل مفتاح مميز.

**ما بقي:**
- BullMQ موجود كمسار توافق/احتياط، ويجب تصريف الوظائف القديمة قبل إيقاف عامل BullMQ.
- منطق Email Fallback النهائي (قراءة التفضيلات، الحضور، unread digest وشروط الأهلية) ما زال ينفذ عبر Express adapter `/internal/go-worker/process-email-fallback`؛ Go يملك الجدولة والطابور، وليس كامل منطق البريد.
- يلزم إثبات أن جميع المنتجين يمرون بالطابور الجديد، ثم مراقبة فترة تشغيل قبل إزالة BullMQ نهائيًا.

**الملفات الأساسية:**
- `apps/go-worker/internal/notificationqueue/worker.go`
- `apps/api/src/shared/notifications/goNotificationQueue.ts`
- `apps/api/src/shared/notifications/pushService.ts`
- `apps/api/src/shared/queue/notificationQueue.ts` (مسار التوافق القديم)
- `apps/api/src/modules/platform/internal-go-worker/internal-go-worker.controller.ts`

### 2. Failed Tasks Replay — منفذ جزئيًا وآمن بقائمة سماح

**ما أضيف:**
- أعمدة محاولات وإعادة جدولة وقفل وحالة Replay في `failed_background_tasks`.
- عامل Go يستخدم `FOR UPDATE SKIP LOCKED`، ومحاولات محدودة، وBackoff، وحالة `NEEDS_REVIEW`.
- إعادة تنفيذ نوعين فقط لهما عقد Idempotency موجود: `FAVORITED_AD_PRICE_CHANGED` و`FAVORITED_AD_SOLD`.
- API adapter يتحقق من payload ويعيد استعمال معالجات الإشعارات الحالية مع `taskId` كمفتاح منع التكرار.

**ما بقي:**
- الأنواع الأخرى لا يعاد تنفيذها تلقائيًا، بل توسم `NEEDS_REVIEW`؛ مثل `AUDIT_LOG_WRITE` و`NOTIFICATION_DELIVERY`، لأن السجلات الحالية لا توفر لكل نوع payload كاملًا وعقد تكرار آمنًا.
- يلزم بناء Handler/Idempotency خاص بكل نوع قبل إضافته إلى allowlist. لا ينبغي إعادة تنفيذها عشوائيًا.

**الملفات الأساسية:**
- `apps/go-worker/internal/failedtaskreplay/replay.go`
- `apps/api/src/shared/jobs/failedBackgroundTasks.ts`
- `apps/api/src/modules/platform/internal-go-worker/internal-go-worker.controller.ts`
- `apps/api/prisma/migrations/20261202200000_go_comprehensive_background_jobs/migration.sql`

### 3. التوصيات وHome Feed — منفذ جزئيًا

**ما هو موجود في Go:**
- فهرس/إسقاط Co-view للعناصر التي تمت مشاهدتها معًا، مع تحديثه من عامل Go.
- API يستهلك الفهرس عبر استعلام التوصيات الحالي عند تفعيل `RECOMMENDATIONS_COVIEW_ENABLED`.

**ما بقي في Node:**
- جلب إشارات المستخدم التفصيلية (الفئات المفضلة، المملوكة، المحفوظة/المتابعة، المدينة).
- التجميع النهائي للأوزان، الاستبعادات الناعمة والصعبة، ترتيب المرشحين، city-first backfill وtrending fallback.
- Home Feed composition وما يرتبط به من عقود العرض والكاش.

**قرار التوافق:** لم أستبدل هذه الخوارزمية بترتيب Go مبسط؛ لأن ذلك قد يغيّر النتائج للمستخدمين. النقل الكامل يتطلب port تكافؤي لكل فروع الإعلانات والمنتجات والخدمات والمتاجر ومزودي الخدمة مع fixtures مقارنة من Node.

**الملفات الأساسية:**
- `apps/go-worker/internal/recommendationindex/`
- `apps/api/src/modules/discovery/recommendations/recommendations.service.ts`
- `apps/api/src/modules/discovery/recommendations/recommendations.repository.ts`
- `apps/api/src/modules/discovery/home/home-feed.service.ts`

### 4. Admin Statistics Snapshots — مكتمل على مستوى الكود

**ما أضيف:**
- جدول `admin_stats_snapshots` للعدادات الأساسية.
- جدول `admin_trend_snapshots` لسلاسل users/ads/reports خلال 90 يومًا.
- عامل Go واحد يحدّث إحصائيات المنصة واتجاه اليوم كل 10 دقائق، مع نفس Advisory Lock لمنع التوازي مع المسار المجدول.
- التحديث الكامل للاتجاهات التاريخية يوميًا.
- `admin.service.ts` يفضّل Snapshots حديثة ويحتفظ بالاستعلام الحي كـ fallback عند غيابها/قدمها.

**حد معروف:** `viewsToday` يحافظ على معنى الاستعلام القديم (مجموع مشاهدات الإعلانات التي أُنشئت اليوم)، وليس مجموع كل مشاهدات اليوم؛ لا توجد حاليًا سلسلة زمنية دقيقة لمشاهدات كل إعلان.

**الملفات الأساسية:**
- `apps/go-worker/internal/platformjobs/maintenance.go`
- `apps/go-worker/cmd/server/workers.go`
- `apps/go-worker/cmd/server/scheduler_native.go`
- `apps/api/src/modules/platform/admin/admin.service.ts`
- `apps/api/src/shared/cache/adminStatsCache.ts`

### 5. Counter Reconciliation — منفذ جزئيًا

**ما أضيف:**
- فحص دوري يقارن مصادر الحقيقة مع الإسقاطات المخزنة.
- يغطي تقييمات البائع وعدد إعلاناته، مؤشرات مزود الخدمة، وملخص مبيعات المتجر.
- يضيف الاختلافات إلى `aggregation_dirty_entities` ويترك للعامل الموجود إعادة بناء القيمة.
- يسجل نتيجة كل تشغيل في `counter_reconciliation_runs`، مع Batch محدود.

**ما لم يُضف:**
- إصلاح `views` و`favorites` و`followers` كعدادات عامة؛ لا توجد لكل منها حاليًا مطابقة مصدر/إسقاط واحدة ومضمونة، وبعضها يستخدم Redis buffers.
- إعادة حساب `seller_profiles.totalSales` من عدّ الطلبات الحالية غير آمنة؛ فهي مرتبطة بانتقالات بيع/إرجاع، وليست دائمًا عدد حالات حالية قابلة للجمع.
- لذلك لا يتم تعديل هذه القيم تلقائيًا دون عقد محاسبي/تشغيلي واضح.

**الملفات الأساسية:**
- `apps/go-worker/internal/platformjobs/maintenance.go`
- `apps/go-worker/internal/aggregationqueue/worker.go`
- `apps/go-worker/cmd/server/scheduler_native.go`

### 6. Marketplace Orders وCoupons Expiration — منفذ جزئيًا

**ما أضيف:**
- Worker Go يعطل الكوبونات المنتهية على دفعات، مع بقاء تحقق تاريخ الانتهاء عند Checkout كحاجز نهائي.
- طابور دائم `marketplace_order_expiry_jobs` لطلبات Marketplace المدفوعة إلكترونيًا وغير المدفوعة فقط.
- Leases ومحاولات وBackoff وDead Letter.
- Go يكتشف ويجدول؛ Express adapter يعيد استخدام معاملة إلغاء الطلب الحالية حتى تبقى إعادة المخزون والتدقيق وOutbox مطابقة للمسار الحالي.
- تشغيل دوري كل 10 دقائق عند تفعيل السياسة، بالإضافة إلى مجدول الصيانة.

**ما بقي/الإعداد المطلوب:**
- `MARKETPLACE_ORDER_PENDING_TTL_HOURS=0` افتراضيًا، أي أن الإلغاء التلقائي معطّل إلى أن تعتمد سياسة العمل مدة واضحة. النطاق المسموح 1..720 ساعة.
- طلبات الدفع عند الاستلام مستثناة عمدًا.
- تنفيذ انتقال الحالة النهائي ما زال في Express adapter لضمان إعادة استخدام منطق المجال والمعاملة الموجودة؛ Go يملك الكشف والجدولة والـ retry.

**الملفات الأساسية:**
- `apps/go-worker/internal/marketplaceexpiry/worker.go`
- `apps/go-worker/cmd/server/workers.go`
- `apps/go-worker/cmd/server/scheduler_native.go`
- `apps/api/src/modules/platform/internal-go-worker/internal-go-worker.controller.ts`
- `apps/api/src/modules/commerce/marketplace-orders/` (خدمة الانتقال الحالية)

### 7. Conversation Retention — مكتمل كأرشفة قابلة للعكس

**ما أضيف:**
- عامل Go يؤرشف المحادثات الخاملة بعد 365 يومًا افتراضيًا، ويمكن ضبطه بين 30 و3650 يومًا عبر `CONVERSATION_RETENTION_DAYS`.
- تحديث إعدادات الطرفين لإخفاء المحادثة من القوائم الافتراضية.
- استثناء المحادثات المثبتة.
- عدم حذف الرسائل أو المرفقات فعليًا؛ الأرشفة قابلة للعكس.
- عند وصول رسالة جديدة، يمسح مسار إنشاء الرسالة علامة الأرشفة العامة ويحدّث إعدادات المستخدمين حتى تعود المحادثة نشطة.

**النطاق المقصود:** هذا تنفيذ آمن للأرشفة والاحتفاظ، وليس حذفًا نهائيًا للرسائل. لم تُضف سياسة حذف بيانات أو مرفقات نهائية.

**الملفات الأساسية:**
- `apps/go-worker/internal/platformjobs/maintenance.go`
- `apps/go-worker/cmd/server/scheduler_native.go`
- `apps/api/src/modules/engagement/conversations/conversations.repository.ts`
- `apps/api/prisma/schema.prisma` (`Conversation.retentionArchivedAt`)

### 8. Full User Data Export — مكتمل كـ Self-Service JSON Export

**ما أضيف:**
- `GET /api/v1/users/me/export`؛ المعرّف يؤخذ من جلسة المستخدم، وليس من ID يختاره العميل.
- Go يبني ملف JSON ضمن Repeatable Read / Read Only Snapshot.
- يتضمن 49 قسم بيانات مرتبطة بالحساب: الملف، الإعلانات، المتاجر والمنتجات، الخدمات، الطلبات، المبيعات، المفضلة، المحادثات والرسائل، التقييمات، الإشعارات، وغيرها.
- لا يرسل Response Headers قبل نجاح إعداد الملف؛ يستخدم ملفًا مؤقتًا ويحذف بعد الإرسال، مع `no-store`.
- لا يصدّر كلمات المرور أو OAuth IDs أو رموز استعادة/تحقق أو أسرار Push.

**الملفات الأساسية:**
- `apps/go-worker/internal/userexport/export.go`
- `apps/go-worker/cmd/server/handlers_exports.go`
- `apps/api/src/` (مسار المستخدم الذاتي وتوجيه Go)

### 9. Backup Restore Verification — مهيأ آليًا في المستودع، وينتظر أول تشغيل فعلي

**ما أضيف:**
- GitHub Action مجدول يوميًا عند `01:37 UTC`، إضافة إلى `workflow_dispatch`.
- `pg_dump` من Neon، gzip validation، SHA-256 manifest.
- استعادة داخل PostgreSQL مؤقت معزول في GitHub Runner باستخدام Docker.
- فحص وجود وقابلية الاستعلام عن 97 علاقة (83 نموذج Prisma إضافة إلى العلاقات الإضافية/المادية و`_prisma_migrations`).
- Artifact يحتفظ بنسخة SQL والـ checksum والـ manifest مدة 30 يومًا.
- اختيار Postgres Major من رأس ملف النسخة متى توفر.

**ما ينتظر:**
- يجب ضبط GitHub Secrets: `DIRECT_URL` أو `DATABASE_URL`.
- لم أستطع تشغيل Restore حقيقي هنا لعدم توفر Docker daemon أو أسرار Neon؛ لذلك هذا جاهز في Workflow لكنه غير مثبت نجاحه على نسخة إنتاج فعلية حتى الآن.

**الملفات الأساسية:**
- `.github/workflows/db-backup.yml`
- `apps/api/scripts/verify-backup-restore.sh`

## الكفاءة والتكلفة

- لم أضف خدمة Redis أو Queue مدفوعة جديدة؛ الطوابير الجديدة تعتمد على PostgreSQL الموجود أصلًا.
- استخدام `SKIP LOCKED` وLeases وBatch sizes صغيرة/محدودة لمنع أكثر من نسخة Go من معالجة الصف نفسه.
- إعادة استخدام مجمّع اتصالات قاعدة البيانات الموجود وعدم فتح Pool إضافي لكل Worker.
- مشاركة Advisory Lock بين الجدولة الدورية والعامل الدائم للعمليات نفسها.
- لا يتم تفعيل سياسة إلغاء الطلبات تلقائيًا دون TTL معتمد.
- لا يتم Replay لنوع فشل لا يملك Handler/Idempotency مثبتًا.

## الترحيل والتفعيل في الإنتاج

1. خذ نسخة احتياطية حديثة قبل تطبيق التغييرات.
2. طبّق migrations بالترتيب، بما فيها:
   - `20261202190000_add_go_email_outbox`
   - `20261202200000_go_comprehensive_background_jobs`
3. نفّذ `prisma generate` ثم ابنِ API وGo بإصدار Go المطلوب في `apps/go-worker/go.mod`.
4. اضبط `EMAIL_OUTBOX_ENCRYPTION_KEY` نفسه على API وGo؛ لا تفعّل Email Outbox حتى تكون مفاتيح ومزود الإرسال صحيحة.
5. تحقق من `/readyz` ومن readiness لكل Worker، ثم فعّل مفاتيح Go على مراحل. `GO_WORKER_NOTIFICATION_QUEUE_ENABLED` يبقى `false` حتى التأكد من تطبيق migration وجاهزية API/Go.
6. أبق BullMQ فترة تصريف للوظائف القديمة، وراقب Backlog/Dead Letter قبل إيقافه.
7. اعتمد سياسة زمن إلغاء طلبات Marketplace أولًا؛ بعدها اضبط `MARKETPLACE_ORDER_PENDING_TTL_HOURS` بقيمة معتمدة بدل الصفر.
8. اضبط GitHub Secrets وشغّل `DB Backup` يدويًا مرة واحدة، ثم تأكد من نجاح Restore Verification قبل اعتبار النسخ موثوقًا.

**لا تتضمن هذه الحزمة أسرار إنتاج، ولا تغيّر إعدادات Render/Neon/GitHub عن بُعد.**

## التحقق المنفذ في بيئة البناء الحالية

- جميع حزم Go: `go test ./...` نجحت في نسخة توافق محلية.
- جميع حزم Go: `go vet ./...` نجح في نسخة التوافق نفسها.
- `gofmt -l apps/go-worker`: لا ملفات غير منسقة.
- فحص TypeScript النحوي بالـ `transpileModule`: 506 ملفات، 0 أخطاء.
- GitHub Actions YAML: 38 ملفًا صالحًا.
- `bash -n apps/api/scripts/verify-backup-restore.sh`: نجح.
- قائمة Restore Assertions: 83 Prisma models، و97 علاقة متوقعة فريدة، ولا يوجد نموذج Prisma غائب عن القائمة.

**قيد الاختبار:** المستودع يطلب Go `1.27.0` وToolchain `1.27.4`، والمتاح محليًا Go `1.23.2`. لذلك أُجري اختبار Go في نسخة مؤقتة توافقية على Go 1.23 مع stub محلي لسائق pgx لتأكيد compile واختبارات الوحدات التي لا تحتاج قاعدة بيانات. لم يتم تنفيذ تكامل PostgreSQL حقيقي أو استعادة Docker أو TypeScript type-check الكامل لعدم وجود قاعدة/ Docker/ `node_modules` في هذه البيئة. يلزم تنفيذ هذه الاختبارات في CI باستخدام الإصدارات المعتمدة قبل النشر.

---

## تحديث لاحق — 2 ديسمبر 2026

أضيف بعد هذه المراجعة مسار اختياري لنقل أهلية Email Fallback والحضور وساعات الهدوء وتجميع الرسالة وإدراجها المشفر إلى Go. بقي Express هو المسار الافتراضي والاحتياطي، ولا يتغير السلوك الإنتاجي إلا بعد تفعيل `GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED=true` وتطبيق migration `20261202210000_go_native_email_fallback`. التفاصيل والقيود في [`GO-NATIVE-EMAIL-FALLBACK-2026-12-02-AR.md`](./GO-NATIVE-EMAIL-FALLBACK-2026-12-02-AR.md).
