# تقرير نقل الأعمال الخلفية إلى Go — 2026-12-02

## الخلاصة التنفيذية

هذه الحزمة توسّع Go في الأعمال الخلفية مع الحفاظ على Express بوصفه طبقة HTTP والتحقق والصلاحيات والعقود العامة. لا تعني «نقل كل شيء» تحويل كل منطق التطبيق إلى Go؛ الأعمال التي تعتمد على قرار لحظي في طلب المستخدم أو قواعد خصوصية/احتفاظ غير محددة لا يجوز نقلها بتخمين.

## ما أصبح منفذًا في Go أو مربوطًا به

1. **مطابقة البحوث المحفوظة:** أحداث `SAVED_SEARCH_MATCH_SCAN` تُكتب داخل معاملة إنشاء الإعلان/المنتج/الخدمة وإعادة نشر الإعلان، ويعالج Go المطابقة بصفحات محدودة واستئناف cursor. تم الحفاظ على تطبيع العربية والمرادفات والتصحيح وقواعد التصفية. ملف الاختبار التفاضلي يتضمن 72 حالة من matcher الأصلي في TypeScript.
2. **إرسال البريد:** أضيف جدول `email_outbox` ومستهلك Go. تشفر API الرسالة كاملة بـ AES-256-GCM قبل التخزين، ثم يرسل Go عبر Gmail OAuth أو Resend أو SMTP، مع `FOR UPDATE SKIP LOCKED` وlease وretry/backoff وDead Letter. تمحو الرسالة المشفرة فور نجاح الإرسال؛ تنظيف الصيانة يحتفظ بسجلات DEAD لمدة 90 يومًا ويمحو أي payload SENT متبقٍ بعد 30 يومًا. طلبات Resend تستخدم idempotency key؛ تسليم Gmail/SMTP يظل at-least-once عند فقدان إقرار مزود الإرسال بعد قبوله.
3. **Web Push:** أضيف تنفيذ Go أصلي لـ VAPID ES256 وتشفير RFC 8291 `aes128gcm`، مع TTL/urgency/topic، وتصنيف 404/410 لإزالة الاشتراك، وإعادة المحاولة للأخطاء المؤقتة. يمكن استخدام Express adapter كخطة رجوع عند غياب أحد موفري FCM/VAPID. Go يقرأ endpoint ومفاتيح الاشتراك من قاعدة البيانات ولا يسجلها.
4. **Push dispatch وFCM:** استُخدم طابور `notification_push_dispatches` الموجود وعامل Go الموجود، مع دعم Web Push الأصلي. لا تُنشأ طوابير Redis جديدة لهذا المسار.
5. **حذف وسائط الحساب:** عند حذف الحساب تُجمع صور الإعلانات والمنتجات والخدمات وطلبات الخدمة وهوية المستخدم والبائع ومزود الخدمة والمتجر، وتُزال المكررات ثم تُكتب في `media_cleanup_jobs` على دفعات SQL لا تتجاوز 250 سجلًا، ضمن معاملة إخفاء/إخفاء الهوية. عامل Go الحالي يتولى اتصال Cloudinary وإعادة المحاولة.
6. **الأعمال الدورية والتجميعات:** يعتمد المشروع على وحدات Go الحالية لطوابير dirty aggregates وتقييمات البائع وإحصاءات المتجر، وانتهاء الإعلانات والطلبات/الطلبات الخدمية والعروض والتنظيف والتقارير والتحليلات والفهارس. تم تحديث توثيق جدول المجدول ليصف التنفيذ الأصلي والرجوع عبر Express بدقة.
7. **استهلاك قاعدة البيانات:** أضيفت فحوص دنيا لـ `DB_MAX_OPEN_CONNS` عند تشغيل Email Outbox مع Outbox/Push/Webhook والفهارس. وفهارس البريد جزئية لتقتصر على PENDING/DEAD بدل تضخيم فهارس جميع حالات الصفوف.

## مراجعة البنود الـ13

| # | الوظيفة | الوضع بعد هذه الحزمة |
|---|---|---|
| 1 | مطابقة البحوث المحفوظة | **منفذ في Go** عبر Outbox، مع اختبار تكافؤ 72 حالة |
| 2 | البريد الإلكتروني | **منفذ في Go خلف feature flags**؛ التفعيل يتطلب migration ومفتاح تشفير ومزودًا صالحًا |
| 3 | Web Push وFCM | **تسليم القنوات في Go** عند جاهزية VAPID/FCM؛ BullMQ ما زال يدير بعض fan-out/quiet-hours وemail-fallback scheduling في Express، لذلك لم تُلغَ كل عمليات BullMQ |
| 4 | إعادة تشغيل failed background tasks | **غير منقول**. السجل الحالي لا يحتوي لكل الأنواع على مدخلات كافية أو مفتاح idempotency؛ إعادة AUDIT_LOG أو fan-out قد تنشئ سجلات/إشعارات مكررة أو ناقصة. Go ينفذ retention والمراقبة فقط |
| 5 | حذف الحساب | **منقول جزئيًا**: حذف الوسائط على دفعات عبر Go. التحقق وإلغاء الجلسات وإخفاء الهوية وإخفاء الإعلانات تبقى في معاملة Express لحماية عقد حذف الحساب الحالي |
| 6 | إحصائيات الأدمن | **لم تُنشأ snapshots جديدة**. `getStats` لديه cache قصير، و`getOpsQueue` تجميعي؛ لا نضيف جدولًا دوريًا قبل قياس الحمل وتحديد حداثة البيانات المطلوبة |
| 7 | Home Feed والتوصيات | **منقول جزئيًا**: Go يبني إسقاط co-view affinity قابلًا لإعادة البناء. ترتيب النتائج الشخصية والأهلية وHome Feed تبقى في Express حتى توجد مواصفة scoring مشتركة واختبارات مقارنة |
| 8 | تقييمات وشارات/عدادات | **التجميعات الأساسية موجودة في Go** عبر durable aggregate queue. لا يعني ذلك أن كل badge أو كل read-time computation صار Go |
| 9 | مصالحة العدادات | **غير مفعلة كإصلاح تلقائي**. تدقيق البيانات يكشف الفروقات؛ لا نكتب فوق العدادات قبل تحديد مصدر الحقيقة لكل عداد واختبار إعادة البناء |
| 10 | انتهاء الطلبات والكوبونات | **جزئي**: Go يعالج مسارات انتهاء موجودة مثل service/open requests والعروض. لا يفرض إلغاء Marketplace orders أو حالة coupon جديدة بلا سياسة أعمال وتواريخ/حالات محددة |
| 11 | أرشفة/حذف المحادثات | **غير منقول** لعدم وجود سياسة retention/احتفاظ قانوني وتوافق مع المحادثات النشطة والمرفقات |
| 12 | تصدير بيانات المستخدم الكامل | **غير مكتمل**: وحدات Go الموجودة تغطي بعض exports الإدارية/المنتجات/المبيعات، وليست حزمة تصدير كاملة لكل بيانات صاحب الحساب |
| 13 | التحقق الدوري من النسخ الاحتياطية | **غير منقول**؛ يتطلب صلاحيات ومصدر backup وبيئة استعادة معزولة. تشغيل restore تلقائيًا على قاعدة الإنتاج غير مقبول |

## حدود BullMQ الحالية

لم يُحذف BullMQ من المشروع. ما زالت Express تنفذ منطق fan-out لبعض استدعاءات `pushService.notifyUser`، وجدولة quiet-hours وبعض رسائل email digest. نقل هذه المسارات بأمان يتطلب توحيد منتجيها مع durable dispatch ledger، والمحافظة على collapse semantics والإشعارات الحالية، وليس مجرد جعل Go يقرأ Redis Queue. البريد الذي ترسله `emailService` يمر عبر Go عندما يكون `EMAIL_OUTBOX_ENABLED=true` حتى لو كان سبب الإرسال BullMQ email-fallback.

## إعدادات التفعيل

### قبل أي تفعيل

1. انشر الشيفرة على staging أولًا.
2. طبّق migration عبر Prisma deploy: `20261202190000_add_go_email_outbox`، وتأكد من تطبيق migrations السابقة المطلوبة لطوابير Go.
3. أنشئ مفتاحًا واحدًا 32-byte base64url وشاركه سرًا بين API وGo:

   ```bash
   openssl rand -base64 32 | tr '/+' '-_' | tr -d '='
   ```

4. اضبط مزود بريد مكتملًا في الخدمتين: Gmail OAuth بالكامل، أو Resend مع `SMTP_FROM_EMAIL`، أو SMTP مع host/user/password/from. يجب تطابق إعدادات المزود.
5. في Go: `GO_WORKER_EMAIL_OUTBOX_ENABLED=true` و`EMAIL_OUTBOX_ENCRYPTION_KEY=<same-key>`.
6. انتظر ظهور `emailOutbox: ready` في `/readyz` قبل تفعيل `EMAIL_OUTBOX_ENABLED=true` في API.

### Push

1. اضبط `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` في Go بنفس زوج المفاتيح الذي يستخدمه الويب، مع مطابقة `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
2. لضمان FCM أصلي في Go، اضبط بيانات Firebase service account في Go. وإلا يبقى Express adapter fallback.
3. اضبط `GO_WORKER_PUSH_DISPATCH_ENABLED=true` و`GO_WORKER_API_URL` و`GO_WORKER_TOKEN`، ثم تحقق من `/readyz` وstatus route.
4. بعد التحقق فقط، فعّل `GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED=true` في API. أبقِ provider credentials في API كخطة رجوع.

### حدود الاتصالات

يجب ضبط `DB_MAX_OPEN_CONNS` وفق مجموعة العمال المفعلة، لا رفعه عشوائيًا. Email+Outbox يحتاج 3، Email+Outbox+Push يحتاج 5، وEmail+Outbox+Push+Webhook يحتاج 6؛ والفهارس تزيد اتصالًا احتياطيًا. راعِ حد الاتصالات الإجمالي في Aiven لجميع خدمات API/Go وليس لكل عملية منفردة فقط.

## التحقق المنفذ

- نجحت اختبارات الحزم المعزولة لـ 21 وحدة Go داخلية (ومنها `webpush`, `emailoutbox`, `savedsearchmatch`, `aggregationqueue`, `failedtaskretention`, `analyticsretention`, `requestexpiry`, `adexpiry`, `serviceexpiry`, `notificationdigest`, `notificationretention`, `analyticsrollup`, `recommendationindex`, `promotionlifecycle`, `salesjobs`, exports, reports, fraud/data-integrity).
- نجحت اختبارات `pushdispatch` عبر GOPATH مؤقت.
- نجحت اختبارات `config.go` و`config_test.go` المعزولة، بما فيها حدود اتصال البريد مع Outbox/Push.
- اجتاز `gofmt` جميع ملفات Go التي عدلتها.
- اجتازت 22 ملفات TypeScript/TSX متغيرة فحص transpile النحوي دون أخطاء.
- **لم يُنفذ** `go test ./...` على الوحدة الكاملة: المشروع يطلب Go `1.27.4`، والبيئة المحلية المتاحة Go `1.23.2`، وتنزيل toolchain محجوب. كما لم تتوفر `node_modules` أو Prisma CLI، لذا لم يُنفذ Jest أو TypeScript type-check كامل أو `prisma validate`.
- لم تُنفذ اختبارات تكامل حقيقية ضد PostgreSQL/Redis أو Cloudinary أو مزودي البريد أو Push Service؛ يلزم staging قبل تحويل flags إلى `true`.

## خلاصة صريحة

هذه الحزمة تنفذ نقلًا إضافيًا ذا أثر فعلي، لكنها **لا تنقل جميع البنود الـ13 بالكامل**. البنود المتبقية موضحة أعلاه بدل وضع عامل يعيد تشغيل عمليات غير آمنة أو اختراع سياسة حذف/إلغاء/تصدير غير موجودة. لا تُفعّل الميزات الاختيارية على الإنتاج قبل تطبيق migrations والتحقق من readiness واختبار إرسال تجريبي.
