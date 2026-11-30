# تقرير تحسينات Go Worker — MarketPlat

## الملخص

تتضمن هذه النسخة تحسينات في موثوقية Outbox والإشعارات، واستعادة Activity Buffer، وإعادة المحاولة، والمراقبة، واختبارات التكامل. الهدف هو تقليل احتمال فقدان الأعمال الخلفية، وعزل الأعطال، وإتاحة تتبع المهام المتأخرة أو الفاشلة.

## ما الذي تغير؟

### 1. نشر الإشعارات بعد حفظها

- أصبح مسار Go يستدعي واجهة نشر صارمة في Express.
- لا يُعتبر النشر مكتملًا إذا فشل التحقق من إبطال كاش عدد الإشعارات أو حفظ حدث SSE في Replay Buffer أو تأكيد Redis Pub/Sub.
- أخطاء النشر تعود إلى عامل Outbox كي تُسجّل وتُعاد المحاولة بدل إقرار الحدث بنجاح زائف.
- مسارات الإشعارات الأخرى في التطبيق ما زالت تستخدم السلوك الاعتيادي غير الصارم، حتى لا يتحول انقطاع Redis إلى فشل عام لكل عمليات التطبيق.

### 2. فصل Outbox عن Notification Fanout

- يعالج عامل Outbox الحدث وينشئ سجلات PostgreSQL.
- يلتقط عامل Fanout مستقل أحداث الأنواع التي يدعمها Go وينشر الإشعارات على صفحات من 50 سجلًا.
- يُحفظ Cursor بعد تأكيد الصفحة فقط؛ وعند فشل صفحة لاحقة، تبدأ المحاولة التالية من آخر Cursor مؤكد.
- توجد حالة مستقلة للمحاولات وموعد المحاولة التالية وآخر خطأ وDead Letter.
- الحد الأقصى لمحاولات Fanout هو 12، مع Backoff وإيقاف مؤقت عبر Circuit Breaker بعد تكرار أخطاء الخدمة التابعة.
- يظل عامل Express مسار استرداد للأحداث المتوافقة، ويستخدم قفل قاعدة البيانات نفسه لتفادي معالجة الحدث بالتوازي مع Go.
- هذا التصميم يحقق تسليمًا من نوع At-least-once؛ يجب أن تظل عمليات النشر Idempotent لأن إعادة المحاولة بعد انقطاع الاتصال قد تحدث بعد تنفيذ جزئي.

### 3. تقوية Activity Buffer

- نقل البيانات إلى `inflight` قبل معالجتها، وعدم إزالة بيانات `inflight` إلا بعد حفظها أو عزلها.
- استخدام معاملات PostgreSQL ومفاتيح Idempotency للتعامل مع إعادة التشغيل بعد نجاح Commit وقبل تأكيد Redis.
- عزل السجل الذي يخالف قيدًا أو يعود إلى مستخدم غير موجود، بدل إبقاء الدفعة الصحيحة كلها عالقة.
- تخزين Dead Letter بفترة احتفاظ لكل سجل على حدة (90 يومًا)، بدل تمديد عمر جميع السجلات عند كل كتابة جديدة.
- أخطاء الاتصال أو أخطاء SQL القابلة لإعادة المحاولة لا تُعامل كسجلات تالفة.

### 4. المراقبة والتعافي

- إضافة مقاييس Prometheus لطوابير Outbox وFanout وPush وActivity/Views، وحالة اتصالات PostgreSQL وRedis.
- إضافة مسار `/metrics` المحمي بمصادقة الخدمة الداخلية.
- توفير أمثلة إعداد Prometheus، وتنبيهات، ولوحة Grafana.
- إضافة Circuit Breaker لمسار Notification Fanout، ومقياس لحالة فتحه.

### 5. قاعدة البيانات

توجد هجرتان مرتبطتان بميزة Fanout في هذه النسخة:

- `20261129190000_outbox_notification_fanout_retries`
- `20261129200000_outbox_fanout_reliability`

الأولى تضيف حالة اكتمال نشر الإشعارات، والثانية تضيف Cursor ومحاولات النشر وموعد إعادة المحاولة وحقول Dead Letter والفهارس الداعمة.

كما أضيف فهرس `text_pattern_ops` لعمليات البحث ببادئة `idempotencyKey`. يجب التحقق من خطة الاستعلام على نسخة بيانات مماثلة للإنتاج باستخدام `EXPLAIN (ANALYZE, BUFFERS)`؛ وجود الفهرس لا يضمن وحده أن PostgreSQL سيختاره في كل توزيع بيانات.

## خطوات النشر

1. خذ نسخة احتياطية من PostgreSQL وRedis قبل النشر.
2. انشر API الذي يحتوي على تغييرات strict notification fanout والـ recovery worker.
3. شغّل من مجلد API:

   ```bash
   npx prisma migrate deploy
   ```

   لا تفعّل Go Outbox Primary قبل نجاح الهجرتين السابقتين.
4. انشر Go Worker المبني باستخدام Go `1.27.4` وصورة التشغيل المحدثة.
5. تأكد من ضبط `DATABASE_URL` أو `GO_WORKER_DATABASE_URL`، و`GO_WORKER_TOKEN`، و`GO_WORKER_API_URL` على عامل Go. يجب أن يستخدم API وGo قاعدة البيانات وRedis نفسيهما، وأن يتطابق الرمز الداخلي.
6. تأكد من جاهزية `/healthz` و`/metrics`، ومن اتصال PostgreSQL وRedis، ومن عدم تراكم Dead Letter.
7. فعّل `GO_WORKER_OUTBOX_ENABLED=true` على Go، ثم `GO_WORKER_OUTBOX_PRIMARY_ENABLED=true` على API ضمن طرح منسق بعد التأكد من توافق النسختين. اترك مسار Express الاحتياطي متاحًا.
8. راقب `pendingNotificationFanoutCount`، و`deadLetterNotificationFanoutCount`، و`marketplat_notification_fanout_circuit_open`، وأخطاء Redis وPostgreSQL بعد التفعيل.

يجب أن يكون لدى Go اتصالان مفتوحان على الأقل في PostgreSQL عند تفعيل عامل Outbox، وفق تحقق الإعدادات الموجود في `config.go`.

## Redis والتشغيل طويل الأمد

- فعّل Redis Persistence المناسب لبيئتك (AOF و/أو RDB) حتى لا تكون قوائم `pending` و`inflight` وبيانات الطوابير عرضة للفقد عند إعادة تشغيل Redis.
- استخدم سياسة تمنع إخلاء مفاتيح الطوابير، مثل `noeviction`، أو اعزل مفاتيح الطوابير في Redis مخصص بسياسة مناسبة.
- راقب مساحة Redis وحجم مفاتيح Dead Letter، ولا تحذف بيانات `inflight` يدويًا قبل التحقق من محتواها.

## الاختبارات والتحقق

- اختبارات وحدات Go: `go test ./internal/...`
- اختبارات Race: `go test -race ./internal/...`
- الفحص الساكن: `go vet ./internal/...`
- اختبار تكامل Activity وPostgreSQL/Redis: `go test -tags=integration -race ./internal/activitybuffer`
- اختبار تكامل Fanout وPostgreSQL: `go test -tags=integration -race ./internal/outboxworker`

اختبارات التكامل تحتاج متغيرات بيئة منفصلة:

- `MARKETPLAT_TEST_DATABASE_URL`
- `MARKETPLAT_TEST_REDIS_ADDR`

ويتم تشغيلها في GitHub Actions ضمن خدمة PostgreSQL وRedis مؤقتتين.

## حدود التحقق في بيئة إعداد هذه النسخة

اجتازت اختبارات حزم Go الداخلية واختبارات Race و`go vet` محليًا على أداة Go المتاحة في البيئة. أداة البيئة كانت Go `1.23.2`، لذلك جرى مؤقتًا تعديل توجيه إصدار Go أثناء الاختبار المحلي ثم استرجاع `go.mod` إلى `go 1.27.0` و`toolchain go1.27.4` قبل تجهيز النسخة.

تمت إضافة اختبارات التكامل إلى CI وتجميعها/فحصها، لكنها لم تُشغّل هنا على PostgreSQL وRedis فعليين. كما لم يتوفر تنزيل اعتماد `pgx` أو أداة Go 1.27.4، ولم تكن تبعيات Node وقاعدة بيانات تشغيلية متاحة لإجراء TypeScript type-check كامل أو تطبيق Prisma migrations على قاعدة فعلية. لذلك يجب اعتبار نجاح CI والتجربة على بيئة staging شرطًا قبل تفعيل Go Primary في الإنتاج.


## توسعة Go Worker — البحث واستيراد/تصدير المنتجات

### 1. اقتراحات البحث الشائعة

- أضيفت Materialized View باسم `search_query_trends_mv` تعتمد على أحداث `SEARCH` من آخر 14 يومًا.
- لا يظهر مصطلح في الاقتراحات الشائعة إلا إذا ظهر في خمس جلسات مختلفة على الأقل.
- تُستبعد الاستعلامات التي تبدو كعناوين بريد إلكتروني أو روابط أو أرقام هواتف فقط، وكذلك القيم التي تحتوي على محارف تحكم.
- يُحدّث Go هذا الإسقاط مع `search_suggestions_mv` تحت قفل Advisory واحد. ويُعلّم حالة الفهرس بأنها stale قبل التحديثين، ثم ينشر freshness timestamp بعد نجاحهما معًا. إذا تعطل العامل في منتصف العملية، يعود API إلى الاستعلامات المباشرة بدل قراءة إسقاطين من جيلين مختلفين.
- تبقى أسماء المنتجات والمتاجر والفئات ذات الأولوية. تُضاف عبارات البحث الشائعة كمصدر اقتراح منخفض الأولوية ولا تُستبدل بها نتائج الكتالوج.
- أضيف `trendingRows` إلى حالة الفهرس ومخرجات التشخيص.

### 2. استيراد مخزون المنتجات عبر CSV

مسار API:

`POST /products/import/inventory?storeId=<store-id>`

أرسل الملف كنص خام مع `Content-Type: text/csv`.

القواعد:

- ملف UTF-8 وبحد أقصى 1 MiB و250 صف منتجات.
- الأعمدة القابلة للتعديل: `price`, `discountPrice`, `wholesalePrice`, `wholesaleMinQty`, `stockQuantity`.
- `productId` مطلوب في كل صف. يسمح ببعض أعمدة التصدير الإضافية للقراءة فقط مثل `name` و`category` و`availability` و`views`.
- الخلايا الفارغة تعني «لا تغيّر القيمة الحالية»؛ لا يستخدم هذا الاستيراد لمسح خصم أو سعر جملة بقيمة فارغة.
- يجب تقديم `wholesalePrice` و`wholesaleMinQty` معًا، والخصم يجب أن يكون أقل من السعر.
- يرفض الملف كاملًا قبل أي تعديل إذا كان فيه معرف منتج مكرر أو منتج لا ينتمي إلى المتجر المحدد أو منتج محذوف.
- بعد التحقق المسبق، يمر كل صف عبر `productsService.updateProduct` في Express. لذلك تظل قواعد صلاحيات المتجر، وتحقق الحالة السعرية، وحركة المخزون، وإبطال الكاش، وسجل النشاط، وتقييم الاحتيال ضمن المسار المعتمد.
- يجري التطبيق بالتتابع لكل صف. إذا فشل تحديث بسبب حالة خاصة بمنتج، يستمر في الصفوف الأخرى ويعيد ملخصًا بعدد النجاح والفشل وأسباب الفشل. لذلك الاستيراد ليس معاملة واحدة شاملة؛ يجب مراجعة تقرير الفشل وإعادة المحاولة للصفوف المتبقية فقط.
- لا ينشئ الاستيراد منتجات جديدة ولا يرفع صورًا؛ الإنشاء والصور يظلان في مسار Express المعتاد.

### 3. تصدير كتالوج المنتجات

مسار API:

`GET /products/export.csv?storeId=<store-id>`

- يخضع للمصادقة والتحقق من صلاحية `manageProducts` على المتجر المحدد.
- يجرى التصدير عبر Go أولًا، مع fallback إلى Prisma في Express عند عدم توفر العامل.
- يستخدم Keyset Pagination على `id` ودفعات 500 صف لتجنب تحميل الكتالوج كاملًا في الذاكرة.
- يشمل الملف `productId`, `name`, `category`, `price`, `discountPrice`, `wholesalePrice`, `wholesaleMinQty`, `availability`, `stockQuantity`, `views`, `createdAt`, `updatedAt`.
- تُحمى الخلايا التي قد تُفسّر كصيغ Spreadsheet من CSV Formula Injection في مساري Go وExpress.

### 4. التوصيات

يوجد بالفعل محرك توصيات في `apps/api/src/modules/discovery/recommendations` يدعم الإشارات السلوكية، والتصنيف حسب الاهتمام، والاستبعاد، والترند المحلي والعام. أبقينا قرار التوصية وتخصيص المستخدم في Express لتجنب إنشاء محرك ثانٍ مختلف عن قواعد التطبيق. التوسعة الحالية تضيف طبقة اقتراح عبارات البحث إلى محرك الاكتشاف، ولا تستبدل محرك توصيات المنتجات الحالي.

### 5. ملفات التغيير الرئيسية

- `apps/go-worker/internal/productcsv`: تحليل CSV والتحقق منه.
- `apps/go-worker/internal/productexport`: تصدير المنتجات بدفعات.
- `apps/go-worker/internal/searchindex`: تحديث اقتراحات الكتالوج واتجاهات البحث.
- `apps/api/src/modules/commerce/products/products-inventory-csv.ts`: الاستيراد والتصدير الاحتياطي في Express.
- `apps/api/src/modules/commerce/products/products-bulk.controller.ts`: متحكم endpoints.
- `apps/api/src/modules/commerce/products/products.routes.ts`: تسجيل المسارات والحماية.
- `apps/api/src/modules/discovery/search/search.repository.ts`: دمج اتجاهات البحث في الاقتراحات.
- `apps/api/prisma/migrations/20261130130000_search_query_trends_projection`: إسقاط اتجاهات البحث ومؤشر حالته.

### 6. خطوات النشر

1. خذ نسخة احتياطية من PostgreSQL.
2. انشر API الذي يحتوي المسارات الجديدة.
3. شغّل `npx prisma migrate deploy` من `apps/api`.
4. انشر Go Worker المطابق للنسخة، مع `GO_WORKER_TOKEN` وبيانات PostgreSQL الصحيحة.
5. فعّل `GO_WORKER_SEARCH_INDEX_ENABLED=true`.
6. اختبر `POST /products/import/inventory` على متجر تجريبي وملف محدود، ثم اختبر `GET /products/export.csv`.
7. راقب `/internal/search/index-status` وتأكد من أن `fresh=true` وأن `trendingRows` معقول.

### 7. التحقق وحدوده

- نجحت اختبارات الوحدات وRace و`go vet` للحزم المستقلة `productcsv`, `productexport`, `searchindex` باستخدام Go المحلي `1.23.2` في وضع `GO111MODULE=off`، حتى لا يعتمد الاختبار على تنزيل toolchain المشروع.
- أضيفت اختبارات لمسار تحليل CSV في `cmd/server/main_test.go`، لكن لم أتمكن من تشغيل حزمة الخادم كاملة لأن `go.mod` يطلب Go `1.27.4` واعتمادياته غير متاحة في بيئة الفحص.
- لم تتوفر `node_modules`، لذلك لم ينفذ TypeScript type-check أو Jest أو Prisma migration ضد PostgreSQL حقيقي. فُحصت الملفات المعدلة نحويًا فقط باستخدام TypeScript compiler API العالمي.
- يجب تنفيذ `pnpm --dir ../.. --filter @marketplat/contracts build` ثم TypeScript type-check وJest و`prisma migrate deploy` وCI كامل على بيئة المشروع قبل اعتماد هذه الإضافات للإنتاج.
