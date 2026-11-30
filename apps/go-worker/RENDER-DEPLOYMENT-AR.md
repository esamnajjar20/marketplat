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
