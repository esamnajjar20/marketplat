# تقرير مراجعة Diff مشروع MarketPlat — 2026-12-02

## نطاق العمل

- مصدر المراجعة: `marketplat-full-20261202-151000.txt` (62 مسارًا متغيرًا، 5,623 سطرًا في ملف diff).
- قاعدة العمل: نسخة المشروع الكاملة `marketplat-go-native-email-fallback-fixed-2026-12-02.zip`.
- لم تتوفر بيانات Git الأصلية (`.git`) داخل ZIP؛ لذلك لا يمكن إنتاج `git diff` موثوق بين HEAD والنسخة النهائية، ولا التحقق من حالة staging أو الملفات غير المضافة.

## إصلاحات أُجريت في هذه الدفعة

### 1. Go config compile failure

- أضيف الحقلان `FailedTaskReplayEnabled` و`AdminStatsSnapshotEnabled` إلى `config`.
- كان `loadConfig()` يقرأهما، وكان `newServer()` وعمّال Go يستخدمونهما، لكن بنية `config` لا تعرّفهما؛ وهذا خطأ تجميع مؤكد.

### 2. Advisory lock collision

- كان `report:admin-stats-snapshot` و`report:admin-trend-snapshot` يستخدمان `adminStatsSnapshotLockID` نفسه.
- أضيف `adminTrendSnapshotLockID = 731904314`، مع اختبار يفرض اختلاف القفلين.

### 3. Optional Go-only scheduled jobs

- أضيف `skipWhenNotReady` و`goOnly` لتعريف المهام المجدولة.
- عند تعطيل علم لقطات الإحصاءات، تُسجّل المهمة كتجاوز مقصود بدل إرسالها إلى Express adapter غير موجود لهذه المهام.
- عند فشل تنفيذ مهمة Go-only، لا يتم توجيهها إلى Express كاحتياط زائف؛ يُسجل الخطأ بوضوح.
- أضيف اختبار يثبت أن تعطيل اللقطات لا يستدعي مسار Express.

### 4. Account deletion Cloudinary coverage

وسّع جمع معرّفات Cloudinary قبل حذف الحساب ليشمل:
- مرفقات `Request` العامة.
- صور `StoreCollection`.
- صور القصص باستخدام `mediaUrl` و`mediaPublicId`.
- الصور المسجلة في `AdImageOfflineOperation`.
- `DirectUploadIntent.publicId`.

تُضاف الأصول إلى طابور `media_cleanup_jobs` داخل معاملة تعطيل الحساب كما في المسار السابق. لم أضمّن صور الرسائل أو سجلات مرفقات لا يملكها المستخدم وحده لتجنب حذف أصول قد يحتاجها طرف آخر.

## فحوصات نُفذت

| الفحص | النتيجة | القيد |
|---|---|---|
| `go test ./...` | ناجح لكل حزم Go | على نسخة توافق Go 1.23.2، بعد تعديل نسخة مؤقتة من go.mod واستبدال pgx بـ stub؛ ليس بناء إنتاج |
| `go vet ./...` | ناجح | بنفس بيئة التوافق |
| TypeScript transpile syntax | 35 ملف TS/TSX، صفر أخطاء Syntax | لا يساوي TypeScript typecheck |
| GitHub Actions YAML parse | ناجح لملفي cron وdb-backup | لا يثبت صلاحية GitHub runner أو secrets |
| `bash -n` | ناجح لسكربت restore | لم يتم تشغيل Docker أو restore فعلي |
| `gofmt` | طُبّق على ملفات Go المعدّلة | — |

## قيود لم يمكن تجاوزها

1. المستودع يطلب Go 1.27.4، بينما البيئة المتاحة Go 1.23.2، وتنزيل toolchain غير متاح بسبب انقطاع الشبكة.
2. لا توجد `node_modules` أو `pnpm` في البيئة؛ لذلك لم يُشغّل `tsc --noEmit` أو Jest أو Prisma generate/validate.
3. لا توجد PostgreSQL/Redis/Cloudinary/SMTP production credentials؛ لم تُختبر المعاملات أو الترحيلات أو إرسال البريد/Push فعليًا.
4. لم يُنفّذ اختبار استعادة نسخة احتياطية داخل Docker.
5. لا يحتوي ZIP على `.git`، لذلك لا يمكن إثبات حالة الملفات الجديدة في Git أو مقارنة HEAD بدقة.

## إجراءات مطلوبة قبل الدمج والإنتاج

1. على بيئة التطوير ذات Go 1.27.4: `cd apps/go-worker && go test ./... && go vet ./...`.
2. تثبيت الاعتماديات باستخدام pnpm وفق lockfile، ثم تشغيل TypeScript typecheck واختبارات API المتأثرة.
3. تشغيل `pnpm exec prisma validate` و`pnpm exec prisma generate`، ثم تطبيق migrations على قاعدة Staging فقط.
4. اختبار حذف حساب تجريبي والتحقق من إنشاء `media_cleanup_jobs` لجميع فئات الصور المذكورة.
5. تشغيل `workflow_dispatch` للنسخ الاحتياطي والتحقق من restore على GitHub Actions بعد ضبط `DIRECT_URL` أو `DATABASE_URL` ووجود صلاحية Docker.
6. مراجعة `git status --short` و`git diff --check` و`git diff --stat` في المستودع الأصلي قبل الدفع.

## خلاصة الحالة

أُصلحت العيوب المؤكدة أعلاه وأُجريت فحوصات ثابتة واختبارات Go في بيئة توافق. لا يصح وصف النسخة بأنها اجتازت TypeScript typecheck أو Prisma validation أو تكامل الإنتاج. يلزم إكمال قائمة التحقق قبل الدمج النهائي.
