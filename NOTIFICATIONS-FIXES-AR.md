# تقرير تنفيذ إصلاحات نظام الإشعارات — MarketPlat

**التاريخ:** 3 ديسمبر 2026  
**النسخة الأساسية:** `marketplat-fixed.zip`  
**نوع التنفيذ:** تعديل المصدر، إضافة اختبارات انحدار، وفحوص ساكنة/اختبارات وحدات محددة. لم يتم النشر إلى Render أو دفع التغييرات إلى GitHub.

## الخلاصة

تم تنفيذ الإصلاحات البرمجية القابلة للتنفيذ في نتائج التدقيق ذات الأولوية P1/P2، مع تحسينات إضافية في مسارات Push وقياس الطوابير. تشمل التغييرات توصيل SSE بالويب، منع سباق عداد غير المقروء، التعامل مع المستهلكين البطيئين، تجديد جلسة SSE في الموبايل، وموازنة/تجديد leases لعامل Push القديم، وإصلاحات الواجهة والإعدادات.

لا يعني اجتياز الفحوص الساكنة أن التكامل مع Aiven/Redis أو خدمات FCM/Web Push قد جرى إثباته في الإنتاج؛ لم تتوفر اتصالات وبيانات اعتماد الإنتاج ولا اعتماديات JavaScript لتشغيل مجموعات الاختبار كاملة.

## 1. ما تم إصلاحه

### A. الويب وSSE

- تركيب `NotificationToasts` ومكوّن `Toaster` مرة واحدة من خلال `AppProviders`، وبعد اكتمال hydration والتحقق من جلسة المستخدم. يمنع هذا غياب مستهلك SSE أو تكرار الاشتراك في كل صفحة.
- حذف نقطة التركيب القديمة/المكررة من protected layout.
- إضافة مزامنة احتياطية منخفضة التردد كل 90 ثانية لقائمة الإشعارات والعداد فقط عند انقطاع SSE، مع إيقاف العمل للتبويب المخفي أو غير المتصل أو عند تغير المستخدم. الاتصال السليم يبقى event-driven ولا يعود إلى polling سريع.
- المحافظة على replay/resync وتخزين `Last-Event-ID` بعد معالجة الحدث، مع حد لحجم chunk/frame/buffer الوارد.
- اختبار تركيب طبقة الإشعارات بعد المصادقة.

**الملفات:**
- `frontend/providers/AppProviders.tsx`
- `frontend/components/notifications/AuthenticatedNotificationLayer.tsx` (جديد)
- `frontend/components/notifications/NotificationRuntime.tsx` (جديد)
- `frontend/app/(protected)/layout.tsx`
- `frontend/hooks/useNotificationStream.ts`
- `frontend/__tests__/components/AuthenticatedNotificationLayer.test.tsx` (جديد)
- `frontend/__tests__/components/NotificationToasts.test.tsx`

### B. منع السباق في unread-count cache

- إضافة generation/fencing لكل مستخدم في Redis؛ القراءة لا تقبل قيمة مخزنة ما لم تطابق الجيل الحالي.
- جعل الإبطال ذريًا بواسطة Lua: زيادة الجيل وحذف القيمة في عملية Redis واحدة.
- جعل الكتابة مشروطة بمطابقة الجيل، مع فحص epoch محلي قبل الكتابة إلى L1 وبعدها.
- إضافة invalidation عبر Pub/Sub لتحديث L1 في نسخ API الأخرى، مع دعم صيغة رسالة الإبطال القديمة.
- ربط single-flight في استعلام COUNT بالجيل، وإعادة القراءة مرة واحدة عند حدوث invalidation أثناء الاستعلام؛ لا يعيد طلب قديم كتابة قيمة أقدم بعد الإبطال.
- إضافة اختبارات لحالة delayed writer بعد invalidation ولتحديث الجيل أثناء احتساب العدد.

**الملفات:**
- `apps/api/src/shared/cache/unreadNotificationsCache.ts`
- `apps/api/src/modules/engagement/notifications/notifications.repository.ts`
- `apps/api/tests/unit/unreadNotificationsCache.test.ts` (جديد)
- `apps/api/tests/unit/notifications.repository.test.ts`
- `apps/api/tests/setup.ts`

### C. Backpressure لخادم SSE

- فحص قيمة `res.write()` واحترام backpressure؛ عند امتلاء المسار تتوقف الكتابة حتى `drain`.
- وضع حدود لكل عميل على عدد الأحداث وحجم البيانات المعلقة، وحد مستقل للأحداث المتراكمة أثناء replay.
- عند تجاوز الحد لا يتراكم payload بلا سقف؛ يتم إسقاط الذيل المتطاير واستبداله بعلامة `resync` حتى يعيد العميل بناء الحالة من السجلات الدائمة.
- إيقاف heartbeat أثناء وجود ضغط/كتابة معلقة وتنظيف الطوابير ومستمع `drain` عند الإغلاق.
- إضافة اختبار slow consumer يثبت أن الطابور لا يفرغ 101 حدث متراكم وأنه يرسل resync بدل تضخم الكتابة.

**الملفات:**
- `apps/api/src/shared/realtime/notificationStream.ts`
- `apps/api/tests/unit/notificationStream.test.ts` (جديد)

### D. تطبيق الموبايل واستعادة الاتصال

- تجديد access token مرة لكل token منتهي بدل محاولة واحدة طوال عمر SSE؛ يظل الاشتراك قادرًا على التجديد مرة أخرى عندما ينتهي token الجديد.
- إضافة مهلة heartbeat/قراءة لاكتشاف الاتصال نصف المفتوح، وإلغاء القراءة وإعادة الاتصال عند تجاوز المهلة.
- إضافة jitter إلى backoff لتجنب إعادة اتصال الأجهزة في اللحظة نفسها.
- عدم تصفير سلسلة الفشل لمجرد وصول HTTP 200؛ يتم اعتبار الاتصال مستقرًا عند استلام heartbeat فعلي أو حدث غير `connected`، أو بعد استقرار الاتصال وفق قواعد العميل.
- فرض حدود لحجم chunk/frame/buffer.
- إضافة fallback منخفض الحمل كل 30 ثانية بعد endpoint unsupported أو تكرار الفشل، ويتوقف عند عودة SSE أو خروج التطبيق من المقدمة.
- عند وصول حدث `notification` أثناء شاشة المحادثات، يتم تحديث unread counts فقط بعد debounce، دون إعادة تحميل inbox أو المحادثات كاملة.
- إضافة اختبارات لتجديد token الثاني، وعودة الاتصال، وتفعيل fallback بعد سلسلة فشل النقل.

**الملفات:**
- `apps/mobile/src/features/messaging/chat-live-stream.ts`
- `apps/mobile/src/features/messaging/useChatInboxLiveStream.ts`
- `apps/mobile/src/features/notifications/useNotificationLiveStream.ts`
- `apps/mobile/src/features/messaging/__tests__/chat-live-stream.test.ts`

### E. عامل Go القديم `notificationqueue`

- رفع معالجة أهداف Push من التتابع إلى توازٍ محدود: 3 أهداف في الوقت نفسه كحد أقصى.
- إضافة heartbeat كل 30 ثانية لتجديد lease المهمة والـ targets التي يملكها العامل.
- إلغاء بقية العمل عند فقد ملكية المهمة أو فشل تحديث lease/نتيجة التسليم.
- جعل تحديث نتيجة الهدف مشروطًا ببقاء `lockedBy` للعامل نفسه وبتحديث صف واحد، لتجنب عامل قديم من الكتابة فوق مالك جديد.
- إذا فشل حفظ نتيجة هدف ربما قبله مزود Push، تؤجل إعادة المحاولة إلى ما بعد lease الهدف بدل إعادة المحاولة بعد ثوانٍ قليلة بما قد يكرر الإرسال.
- تقييد التوازي مراعاةً لاتصالات PostgreSQL، وإضافة تحقق إعدادات يرفض تشغيل العامل عندما يكون `DB_MAX_OPEN_CONNS` أقل من الحد الأدنى المعروف.

**الملفات:**
- `apps/go-worker/internal/notificationqueue/worker.go`
- `apps/go-worker/cmd/server/config.go`
- `apps/go-worker/cmd/server/config_test.go`
- `apps/go-worker/README.md`

### F. Push fallback والقياسات

- تحديد التوازي في Express inline Web Push fallback إلى 3 اشتراكات لكل مستخدم بدل `Promise.all` غير المحدود.
- إضافة اختبار يراقب الحد الأقصى للتوازي.
- إضافة Prometheus counters/durations لعمليات `notificationqueue` ونتائج أهداف FCM/Web Push.
- إضافة مؤشرات تشغيلية لعمق الطوابير، dead-letter، أقدم مهمة معلقة، leases المنتهية، أهداف معلقة/فاشلة، وعدد المحاولات.
- الإبقاء على قياس مساري `go_notification_jobs` و`notification_push_dispatches` كلٌّ على حدة لأنهما يستخدمان جداول وعقود إنتاج مختلفة؛ دمجهما دون ترحيل جميع المنتجين قد يؤدي إلى فقد/تكرار إرسال.

**الملفات:**
- `apps/api/src/shared/notifications/pushService.ts`
- `apps/api/tests/unit/pushService.test.ts`
- `apps/go-worker/internal/observability/metrics.go`
- `apps/go-worker/internal/observability/metrics_test.go`
- `apps/go-worker/cmd/server/handlers_health.go`
- `apps/go-worker/README.md`

### G. تجربة المستخدم وإتاحة الاستخدام

- فصل أزرار قراءة/حذف الإشعار عن رابط فتح الصف، ومنع interactive controls المتداخلة.
- إضافة تسميات ودلالات وصولية لعناصر الإجراءات والفلاتر (`aria-pressed` ومجموعات ذات وصف).
- إظهار خطأ تحديث واضح مع الاحتفاظ بالبيانات المعروضة وإتاحة إعادة المحاولة؛ لا تظهر حالة فارغة كاذبة عند فشل الطلب.
- إصلاح NotificationBell لتمييز فشل أول تحميل عن empty state، وعرض تنبيه عند فشل التحديث مع وجود بيانات مخزنة.
- تعديل نموذج التفضيلات ليتتبع pending لكل مفتاح بدل متغير واحد؛ يمنع حفظ المفتاح نفسه بالتوازي ويسمح بمفاتيح مختلفة، ويحمي optimistic rollback من استبدال قيمة أحدث، ويمنع bulk update أثناء وجود حفظ منفرد.
- إبقاء زر تحميل المزيد داخل منطقة التمرير الافتراضية حتى لا يضطر المستخدم إلى التعامل مع منطقة تمرير داخلية وزر pagination خارجها.

**الملفات:**
- `frontend/components/notifications/NotificationRow.tsx`
- `frontend/components/notifications/NotificationsPage.tsx`
- `frontend/components/notifications/VirtualNotificationList.tsx`
- `frontend/components/layout/NotificationBell.tsx`
- `frontend/components/profile/NotificationSettingsForm.tsx`
- `frontend/__tests__/components/NotificationSettingsForm.test.tsx`

## 2. حالة كل بند من التدقيق

| بند التدقيق | الحالة |
|---|---|
| P1: مستهلك SSE غير مركب في الويب | **تم الإصلاح** |
| P2: تجديد Token مرة واحدة فقط لكل stream في الموبايل | **تم الإصلاح** |
| P2: غياب heartbeat watchdog وjitter للموبايل | **تم الإصلاح** |
| P2: سباق unread-count cache بعد invalidation | **تم الإصلاح وإضافة اختبار انحدار** |
| P2: غياب backpressure في خادم SSE | **تم الإصلاح وإضافة اختبار slow consumer** |
| P2: عداد الإشعارات لا يتحدث في شاشة محادثات الموبايل | **تم الإصلاح بتحديث عداد فقط مع debounce** |
| P2: عامل Go القديم بلا تجديد leases وبلا توازٍ محدود | **تم الإصلاح بتوازٍ 3 وheartbeat/ownership checks** |
| P2: حفظ تفضيلات الويب لا يدعم pending لكل مفتاح | **تم الإصلاح** |
| P2: تداخل عناصر التفاعل ودلالات الوصول | **تم الإصلاح** |
| P2: أخطاء refresh لا تظهر مع وجود بيانات سابقة | **تم الإصلاح** |
| P3: زر تحميل المزيد خارج حاوية التمرير الافتراضية | **تم الإصلاح** |
| P3: offset pagination للصفحات العميقة | **لم يتغير عقد API**؛ انظر القسم التالي |
| P3: Push أصلي على iOS | **يتطلب اعتماد/إعداد خارجيًا قبل التفعيل** |

## 3. بنود لم أغيّرها عمدًا

1. **Cursor pagination:** التقرير الأصلي أوصى بالانتقال إلى cursor إذا أظهرت القياسات تدهورًا فعليًا في الصفحات العميقة. لم تتوفر قياسات production لعدد/عمق السجلات ولا benchmark على Aiven. تغيير API الآن سيضيف عقدًا جديدًا ويؤثر في العملاء دون دليل أداء. لذلك بقيت pagination الحالية متوافقة، وأصبح زر تحميل المزيد في موضع أوضح.
2. **iOS Push:** الشيفرة الأصلية تحصر مزامنة Native FCM على Android. تفعيل iOS يتطلب تقريرًا واضحًا بأن iOS ضمن نطاق الإطلاق، وتكوين APNs/FCM في Firebase/Expo، وبيانات اعتماد signing/build صحيحة، واختبار جهاز حقيقي. لم أضع مسارًا شكليًا يوحي بأن iOS يعمل دون تلك الاعتمادات.
3. **توحيد طابوري Push:** لم أدمج `go_notification_jobs` و`notification_push_dispatches`؛ فهما مساران دائمـان مستقلان بعقود ومنتجين مختلفين. أضفت قياسًا لكل منهما، وحددت fallback. الدمج يتطلب تتبع كل producer ومخطط ترحيل يضمن عدم فقد/تكرار الرسائل.

## 4. إعدادات النشر المطلوبة

- إذا كان Go notification queue مفعّلًا، اجعل `GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true` في خدمة Go، وفعّل مسار API المقابل بعد التحقق من migration و`/readyz`.
- لا تضبط `DB_MAX_OPEN_CONNS` أقل من 4 عند تشغيل `notificationqueue` وحده. إذا اجتمع مع Outbox/Push Dispatch/Email/Webhook/index refresh فقد يطلب التحقق حدًا أعلى حسب تركيبة العمال. لا ترفع الحد عشوائيًا مع Aiven؛ احسب مجموع مجمعات Express وGo وعمليات Cron وأي أدوات خارجية.
- تسليم Web Push يحتاج إعداد VAPID الصحيح (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). وتسليم FCM يحتاج بيانات خدمة Firebase/FCM الصحيحة. لا يكفي تشغيل العامل وحده.
- سجل Render السابق أظهر أن Email Outbox لا يملك مزودًا مكتملًا (Gmail OAuth أو Resend أو SMTP). هذا منفصل عن SSE وWeb Push؛ لن يعمل إرسال البريد حتى اكتمال إعداد المزود وتطابق مفاتيح التشفير المطلوبة.
- راقب `/metrics` لمؤشرات `marketplat_notification_queue_*` و`marketplat_push_dispatches_*`، ومؤشرات pending/oldest/expired lease قبل زيادة التوازي.

## 5. التحقق الذي أُجري فعليًا

| الفحص | النتيجة |
|---|---|
| `tools/audit-notification-contract.mjs` | **نجح**: 40 Prisma types و40 category assignments و40 metadata entries |
| فحص صياغة TypeScript/TSX بواسطة TypeScript `transpileModule` | **نجح**: 2,921 ملفًا، صفر أخطاء صياغية |
| `gofmt -d` للملفات المعدلة | **نجح**: لا توجد فروق تنسيق |
| `go test ./internal/observability ./internal/notificationqueue` | **نجح** في نسخة فحص مؤقتة بعد مواءمة directive محليًا مع Go 1.23.2 |
| `go test ./cmd/server` | **لم يكتمل**: وحدة `github.com/jackc/pgx/v5` غير موجودة في cache والتنزيل محجوب |
| اختبارات Vitest/Jest وNext build وTypeScript semantic check | **لم تُشغّل**: `node_modules` غير موجودة وpnpm غير متاح في البيئة |
| API/PostgreSQL/Redis integration | **لم يُنفذ**: لا توجد بيئة Aiven/Redis متاحة للفحص |
| FCM/Web Push/E2E على أجهزة فعلية | **لم يُنفذ**: لا توجد بيانات اعتماد إنتاج/أجهزة اختبار |
| Load test وقياس ذاكرة/زمن SSE في الإنتاج | **لم يُنفذ** |

**تنبيه حول Go:** ملف `apps/go-worker/go.mod` الأصلي بقي كما هو ويطلب Go `1.27.0` وtoolchain `1.27.4`. فحوص الوحدات أعلاه شُغلت على نسخة مؤقتة من الحزمة مع Go `1.23.2`، ولذلك لا تُعد بديلًا عن بناء Render بإصدار المشروع الرسمي.

## 6. الملفات/الاختبارات الجديدة الأبرز

- `frontend/components/notifications/AuthenticatedNotificationLayer.tsx`
- `frontend/components/notifications/NotificationRuntime.tsx`
- `frontend/__tests__/components/AuthenticatedNotificationLayer.test.tsx`
- `apps/api/tests/unit/unreadNotificationsCache.test.ts`
- `apps/api/tests/unit/notificationStream.test.ts`
- تحديث `apps/mobile/src/features/messaging/__tests__/chat-live-stream.test.ts`
- تحديث `apps/go-worker/internal/notificationqueue/worker.go`
- تحديث `apps/go-worker/internal/observability/metrics.go` واختباراتها
- `NOTIFICATIONS-FIXES-AR.md` داخل جذر المشروع

## 7. ما لم يتم

لم يتم الاتصال بمستودع GitHub أو دفع commit، ولم يتم نشر نسخة Render، ولم يتم تغيير متغيرات البيئة عن بُعد. الحزمة المسلّمة هي مصدر معدل جاهز للمراجعة والبناء والنشر بعد تنفيذ متطلبات القسم 4 وتشغيل الاختبارات الكاملة في بيئة المشروع.
