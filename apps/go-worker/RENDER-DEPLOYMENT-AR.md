# إعداد Go Worker على Render

لا تحذف ملف `.node-version` من جذر المستودع؛ فهو يحدد إصدار Node لبقية تطبيقات MarketPlat. لتجنّب تثبيت Node ضمن بناء Go، استخدم Docker runtime وملف Dockerfile الموجود أصلًا داخل `apps/go-worker`؛ ملف البناء متعدد المراحل يثبت إصدار Go ويُخرج صورة تشغيل صغيرة مبنية على Distroless.

اضبط خدمة Go Worker في Render كالتالي:

- **Root Directory:** `apps/go-worker`
- **Runtime / Language:** `Docker`
- **Dockerfile Path:** `Dockerfile`
- **Docker Build Context:** `.`
- **Docker Command:** اتركه فارغًا حتى يعمل `ENTRYPOINT` الموجود في Dockerfile.
- **Health Check Path:** `/healthz`

لا تضف Build Command أو Start Command لخدمة Docker؛ البناء والتشغيل محددان في Dockerfile. احتفظ بمتغير `GO_WORKER_ADDR` الذي يربط الخادم بعنوان ومنفذ الخدمة في Render، ولا تفترض أن Go يقرأ `PORT` تلقائيًا.

## فحوصات الخدمة

- `GET /healthz`: فحص حياة بسيط يعتمد على PostgreSQL، ومناسب لـ Render كي لا يعيد تشغيل العامل بسبب توقف تكامل اختياري أو انشغال كل اتصالات قاعدة البيانات بمهمة صحيحة.
- `GET /readyz`: فحص جاهزية أشد؛ يعيد `503` إلى أن تصبح كل العمال الخلفية المفعّلة جاهزة بعد فحوصات المخطط والاعتماديات. استخدمه للمراقبة أو لموازن تحميل يحتاج readiness، وليس بديلًا تلقائيًا عن فحص الحياة في Render.

لا تسجّل الخدمة قيم متغيرات البيئة أو كلمات المرور أو عناوين الاتصال. الطلبات الناجحة المعتادة وفحوصات الصحة لا تُسجّل؛ تُسجّل أخطاء HTTP والطلبات التي تتجاوز ثانيتين فقط.

## ميزانية اتصالات PostgreSQL على Aiven والخطط الصغيرة

- شغّل نسخة Go Worker واحدة ما لم تكن قد حسبت ميزانية الاتصالات لعدة نسخ. كل نسخة لها مجمّع مستقل.
- في كل خدمة Express اضبط `DB_CONNECTION_LIMIT` على `1` كبداية، واضبط `DB_POOL_INSTANCES` على **مجموع عمليات Node الفعلي عبر كل خدمات Express المتصلة بقاعدة البيانات** (مجموع PM2 workers، وليس عدد الخدمات فقط إن كان لكل خدمة أكثر من عملية). اضبط `DB_OTHER_CONNECTIONS` على مجموع الحد الأقصى لاتصالات Go والـ cron وأي عملاء PostgreSQL آخرين.
- اجعل مجموع `DB_CONNECTION_LIMIT × DB_POOL_INSTANCES + DB_OTHER_CONNECTIONS` أقل من `max_connections` بهامش تشغيلي. فحص السعة الموجود في API يعتمد على هذه القيم، لكنه لا يستطيع تصحيح قيم غير دقيقة تلقائيًا.
- إذا كان Go يشغّل Outbox وPush معًا، فإن الحد الأدنى `DB_MAX_OPEN_CONNS=4`؛ لا تخفضه إلى 1 أو 2 لأن الإعداد سيرفض أو سيجوع العمال. قلّل عدد النسخ ومجمّعات Express أو استخدم PgBouncer مدعومًا من مزود قاعدة البيانات بدل تجاوز هذا الحد.
- عند ظهور `FATAL: remaining connection slots are reserved` راجع `pg_stat_activity` لتحديد `application_name` والاتصالات الفعلية قبل رفع الحدود. لا ترفع `DB_MAX_OPEN_CONNS` عشوائيًا؛ زيادة الحد تستهلك slots إضافية.
