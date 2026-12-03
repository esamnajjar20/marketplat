# تحسين استغلال الموارد والأداء — MarketPlat

## ما تغير في هذه النسخة

### 1. قراءات صفحات التفاصيل

- المنتج: أصبح مسار التفاصيل يستخدم `findPublicDetailById` الذي يجلب حالة تفعيل مالك المتجر والحقول الإضافية والعرض الترويجي الفعّال ضمن إسقاط تفاصيل واحد. حُذفت قراءة المالك المنفصلة وقراءة السعر الترويجي المنفصلة من هذا المسار.
- الخدمة: أصبحت حالة تفعيل مالك مقدم الخدمة ضمن إسقاط تفاصيل الخدمة، وأزيلت الحاجة إلى قراءة المستخدم منفصلًا.
- الإعلان: أصبحت حالة الناشر والمالك وحالة المتجر ضمن إسقاط التفاصيل، مع الاحتفاظ بجميع فحوص الحظر والإخفاء السابقة.
- لا تُسرّب حقول `isActive` أو `suspended` أو علاقات المساعدة إلى DTO العامة. تبقى إسقاطات القوائم ومرجعيات المفضلة أخف، ولا تدفع تكلفة حقول التفاصيل.

هذه التحسينات تقلل عدد استدعاءات Prisma الصريحة في التطبيق. لا تفترض الوثيقة أن Prisma سيحوّل كل العلاقات إلى SQL واحد؛ استراتيجية تحميل العلاقات الفعلية تُراجع من Prisma Query Events أو `pg_stat_statements` بعد النشر.

### 2. البحث الموحد والعدد الدقيق

- حافظنا على العدد الدقيق `pagination.total` وتوقيع API كما هما. لم نستبدل العدد الدقيق بعدد تقريبي أو `hasMore` لأن الويب والموبايل يستهلكان عقد الترقيم الحالي.
- أضيف كاش نتائج مشترك قصير جدًا (Redis: 5 ثوانٍ، L1: ثانية واحدة، حد L1: 300 مفتاح) مع singleflight محلي لكل مفتاح. هذا يخفف تكرار `UNION ALL + COUNT` عند تكرار نفس البحث أو موجات الطلبات المتزامنة.
- لا تُخزّن الاستعلامات الجغرافية بالإحداثيات ولا النصوص التي يتجاوز طولها حد الكاش في `shared/cache-policy.json`. تبقى هذه الطلبات مباشرة إلى PostgreSQL لتجنب مفاتيح عالية الكاردينالية ونتائج تعتمد على إحداثيات دقيقة.
- فشل Redis لا يفشل البحث؛ يتم الرجوع إلى PostgreSQL، وكتابة الكاش غير حاجبة لمسار الاستجابة.
- أضيفت مقاييس `search:results` إلى `app_cache_events_total` و`app_cache_operation_duration_seconds` لقياس hit/miss/bypass ومدة استعلام قاعدة البيانات ونتيجة تحديث الكاش دون تسجيل نص البحث أو أي بيانات مستخدم.

### 3. توحيد مدد الكاش

أُضيفت قواعد `quickReplies` و`forceFresh` إلى السياسة المركزية، وأعيد توليد مرايا السياسة. لا تُضف مددًا محلية إلى مكوّنات جديدة دون إضافة اسم سياسة واضح إلى `shared/cache-policy.json` وتشغيل `node tools/sync-cache-artifacts.mjs` و`node tools/audit-cache-policy.mjs`.

### 4. Redis: عزل عملي لا مضاعفة اتصالات

إعداد Redis الحالي يدعم توجيه الأدوار عبر `REDIS_*_URL`، ويعيد استخدام العميل عندما تتطابق عناوين URL. في بيئة بميزانية واتصالات محدودة، لا ننصح بفصل كل دور إلى خادم مستقل.

ترتيب عزل مقترح عند توفر خادم Redis إضافي فعلي:

1. انقل الكاش القابل لإعادة البناء فقط إلى Redis مستقل (`REDIS_CACHE_URL`) مع سياسة eviction مثل `allkeys-lru` أو `allkeys-lfu` وحد ذاكرة معلوم.
2. لا تنقل `REDIS_BUFFER_URL` أو مفاتيح `*_inflight` إلى ذاكرة قابلة للطرد؛ هذه بيانات عمل مرحلية تحتاج persistence وعدم eviction.
3. يجب أن يتطابق `REDIS_BUFFER_URL` في Express مع `GO_WORKER_BUFFER_REDIS_URL` في Go.
4. لا تفصل الجلسات أو rate limits أو queues إلا عند قياس الضغط والحاجة وتوفر ميزانية الاتصالات. استخدم endpoint واحدًا authoritative لكل دور ولا توزّع الحالة بين خوادم غير مترابطة.
5. لا تضع نفس عنوان Redis في أكثر من إعداد فقط لإيهام النظام بوجود عزل. استخدم متغير الدور فقط عند وجود endpoint مستقل فعلًا.

### 5. Cache Warmup حسب الاستخدام

أضيف `CACHE_WARMUP_CITIES` كإعداد اختياري في API:

- غير مضبوط: يبقى السلوك السابق، أي تسخين جميع المدن المسموحة.
- قائمة مفصولة بفواصل: تسخّن المدن المذكورة فقط، بعد تقاطعها مع `HOME_CITIES`.
- قيمة فارغة: تسخّن الصفحة العامة دون نسخ المدن.
- المدن المجهولة والتكرارات تُهمل، ولا يمكن بهذا الإعداد إنشاء cache keys خارج القائمة البيضاء.

اختر المدن من Cloudflare Analytics أو سجلات API لفترة ممثلة (7–14 يومًا)، لا بالتخمين. ابدأ بالمدن التي تمثل النسبة الأعلى من زيارات الصفحة الرئيسية، ثم قارن Cache Hit Ratio واستهلاك Redis ووقت بناء الصفحة.

### 6. Cloudflare KV والإبطال

لم نفعّل `REFERENCE_CACHE_LONG_TTL_ENABLED` أو `REFERENCE_CACHE_PURGE_READY` تلقائيًا. هذه ليست إمكانات مهملة يمكن تشغيلها بلا شروط؛ قد تخدم بيانات مرجعية قديمة بعد التعديل إذا لم يكن مسار Purge متصلًا ومختبرًا.

قبل التفعيل في بيئة staging:

1. تأكد أن Worker API endpoint `__purge__` منشور وقابل للوصول.
2. طابق `EDGE_WORKER_PURGE_URL` و`EDGE_WORKER_PURGE_TOKEN` مع `PURGE_TOKEN` في Worker، دون كشف القيم في السجلات.
3. شغّل `worker:outbox:prod` وتحقق أن أحداث الإبطال تخرج من Outbox.
4. غيّر عنصرًا مرجعيًا في staging وتأكد أن KV وCloudflare Cache وD1 يتم إبطالها، ثم أعد طلب العنصر وتحقق من القيمة الجديدة.
5. اختبر فشل Worker/الشبكة وإعادة المحاولة وdead-letter قبل تشغيل علمي الجاهزية والـ long TTL.
6. راقب stale reads وpurge backlog بعد التفعيل التدريجي. أوقف long TTL فورًا إذا لم يعد الإبطال موثوقًا.

### 7. فهارس ترتيب الأكثر مشاهدة

لم نضف فهارس `views DESC` عشوائيًا؛ فهارس إضافية على `products` و`service_listings` تزيد كلفة INSERT/UPDATE، كما أن أعمدة `views` تتغير عند flush الدفعات. شغّل `docs/performance/query-plan-checks.sql` في staging ببيانات ممثلة. لا تنشئ الفهرس إلا إذا أظهر `EXPLAIN (ANALYZE, BUFFERS)` فرزًا مكلفًا/قراءة واسعة وكان المسار ضمن أعلى الاستعلامات كلفة.

### 8. Go Recommendation Index

الإعدادان مستقلان عمدًا:

- `GO_WORKER_RECOMMENDATION_INDEX_ENABLED` يشغّل بناء/تحديث الإسقاط في Go.
- `RECOMMENDATIONS_COVIEW_ENABLED` يجعل API يقرأ هذا الإسقاط.

لا تشغّل flag القراءة قبل تطبيق migration وبناء الإسقاط بنجاح والتحقق من `fresh: true` في تقرير الجاهزية. إذا كان العامل مفعّلًا والـ API flag معطّلًا، فهذه سعة بناء لا يستهلكها المنتج؛ راجع إعدادات Render/worker واتخذ قرارًا واعيًا، ولا تفعّل القراءة لمجرد إيقاف الهدر قبل اجتياز preflight.

## اختبارات المصدر المتاحة

شغّل من جذر المشروع:

```bash
node tools/sync-cache-artifacts.mjs
node tools/audit-cache-policy.mjs
node tools/audit-loading-contract.mjs
node tools/audit-rendering-unification.mjs
node tools/audit-notification-contract.mjs
```

اختبارات Jest التي أضيفت/عُدّلت:

- `apps/api/tests/unit/products.repository.test.ts`
- `apps/api/tests/unit/service-listings.repository.test.ts`
- `apps/api/tests/unit/ads.repository.test.ts`
- `apps/api/tests/unit/search.service.test.ts`
- `apps/api/tests/unit/cache-warmup-config.test.ts`

لا تعتبر اختبارات المصدر أو cache audits بديلًا عن قياس PostgreSQL وRedis بعد النشر.
