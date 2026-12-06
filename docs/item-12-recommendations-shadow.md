# البند 12 — نقل خدمة التوصيات إلى Go (تصميم التنفيذ)

الحالة: تصميم معتمد للتنفيذ. لا تفعيل قبل توثيق baseline (البند 11) في `docs/baselines/phase3-baseline.md`.

## الوضع الحالي

- `apps/api/src/modules/discovery/recommendations/recommendations.service.ts` (694 سطرًا) يجمّع مسارات التوصيات: أوزان الفئات لكل مستخدم، المدينة، المتاجر المتابَعة، الرائج، وco-view للعنصر المعروض.
- خدمة Go تملك فهرس co-view أصلًا: `apps/go-worker/internal/recommendationindex` (القفل 731904308، الـMV `recommendation_item_affinity_mv`).
- نمط النداء Go-first الجاهز: `requestJsonWithGoFallback` في `apps/api/src/shared/go-worker/requestJsonWithFallback.ts` (قراءة فقط، مهلة 6 ثوانٍ، تراجع Express تلقائي).
- مسارات الـ/internal في Go تُسجَّل في `cmd/server` (مثال مرجعي: `/internal/scheduler/run-sales-notifications`).

## خطة التنفيذ على خطوتين (PR لكل خطوة)

### PR أ — الظل (shadow)، لا أثر على المستخدم

1. معالج Go جديد `POST /internal/recommendations/aggregate` (قراءة فقط، auth كالمعالجات الداخلية الحالية): يعيد تنفيذ نفس تجميع Express ويعيد نفس شكل `MixedRecommendations` + قيم توقيت داخلية.
2. في Express خلف `GO_WORKER_RECOMMENDATIONS_SHADOW=true` (الافتراضي false): بعد حساب نتيجة Express وإرجاعها للمستخدم، نداء Go في الخلفية (fire-and-forget) مع مقارنة مُسجَّلة: نسبة تطابق المعرفات لكل مسار، الفروقات، وp50 الزمني لكل جانب. الرد للمستخدم يبقى دائمًا نتيجة Express.
3. التحقق: `go test ./...` للمعالج، اختبارات وحدة Express للمقارنة، وتشغيل الظل على mb9x وقراءة سجلات المقارنة.

### PR ب — التبديل خلف flag

1. ربط الخدمة بـ`requestJsonWithGoFallback` خلف `GO_WORKER_RECOMMENDATIONS_ENABLED=true` (الافتراضي false): Go أولًا، تراجع Express الفوري عند الفشل أو نتيجة غير صالحة.
2. التفعيل فقط بعد: baseline موثّق + سجلات ظل نظيفة (تطابق نتائج مقبول، زمن Go لا يتجاوز Express).
3. القياس بعد التفعيل: p50/p95 مقابل baseline، والإبلاغ فورًا إن كانت النتائج أسوأ.

## التراجع

- الظل: إيقاف `GO_WORKER_RECOMMENDATIONS_SHADOW` (بيئة فقط).
- التبديل: إيقاف `GO_WORKER_RECOMMENDATIONS_ENABLED` — مسار Express يبقى كاملًا، والعودة فورية دون نشر.

## المخاطر

- مسار طلبات حي بتخزين SWR مؤقت: النداء الظلي يجب ألا يشارك مدخل الكاش ولا يبنيه بهوية خاطئة (يراعي ملاحظة RECS-CACHE-01: لا إعادة تحقق من Bearer منتهٍ؛ تمرير userIdOverride كما فعل الكاش).
- الضغط المزدوج أثناء الظل: نداء Go قراءة فقط ولا يمس قفل الفهرس (القفل يملكه تحديث الـMV فقط).
