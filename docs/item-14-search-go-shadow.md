# البند 14: نقل خدمة البحث إلى Go — تصميم الظل (shadow)

الهدف من الخطة: «أكبر تخفيف للحمل: البحث هو أسخن مسار قراءة، وفهرسه في Go أصلًا»، مع تحقق «shadow-serve كامل مع مقارنة نتائج وزمن على استعلامات حقيقية». هذا المستند يثبّت التصميم قبل أول PR، على نمط البندين 12 و13.

## الوضع الحالي (Express)

- `GET /api/v1/search` — بحث موحّد عبر 4 كيانات: `ads` و`products` و`store_details` و`service_listings` في UNION ALL واحد بـ SQL خام (`search.repository.ts`، 828 سطرًا)، لأن Prisma لا يدعم UNION عبر نماذج مختلفة.
- كل فرع UNION يختلف عمدًا: `title` مقابل `name`؛ المدينة مباشرة في ads/stores، موروثة عبر `storeId` في products، وفحص احتواء مصفوفة `serviceAreaCities = ANY(...)` في services؛ التقييم من `SellerProfile.averageRating` عبر JOIN مختلف لكل كيان (LEFT في ads لأن `sellerProfileId` nullable)؛ `views=0` ثابتًا للمتاجر.
- النص الكامل: تعبير `setweight(arabic_normalize(...)) || ...` مطابق حرفيًا لفهارس `search_idx` GIN (ترحيلا `add_search_indexes` و`arabic_search_normalization`). أي انحراف في التعبير يفقد الفهرس بصمت — هذا أدق قيد في النقل.
- المسافة: Haversine + bounding box (`haversineExprSql`/`boundingBoxSql`)، نفس اصطلاح `service-providers.repository.ts`، وعمود `distance_km` يكون NULL بلا lat/lng.
- `analyzeSearchQuery` (ذكاء الاستعلام) يوجّه الفلاتر/الترتيب.
- طبقات تخزين مؤقت في الخدمة: L1 داخل العملية + Redis + دمج الطلبات المتزامنة (in-flight) + `guardedCache`. الكاش يبقى في Express في مرحلة الظل، ولا يُنقل إلا مع التبديل الفعلي.
- `GET /api/v1/search/facets` مستودع منفصل (182 سطرًا) — يؤجل لـ PR لاحق، خارج نطاق أول ظل.

## تصميم الظل (PR أ)

1. **معالج Go جديد** `POST /internal/search/query` في mb9x:
   - مدخل: حقول `SearchQuery` كلها بعد تحقق Zod (q, city, type, categoryId, minPrice/maxPrice, condition, sort, page, limit, lat/lng/radius).
   - ينفذ استعلام UNION ALL نفسه بتعبير `arabic_normalize` الحرفي نفسه، ويعيد `{ rows: [{id, type, rank}], pagination, durationMs }` — معرفات مرتبة فقط في الظل، مثل البند 12.
   - حد زمني 8 ثوانٍ مثل معالجي التوصيات.
2. **`searchShadow.ts` في Express** خلف `GO_WORKER_SEARCH_SHADOW` (معطل افتراضيًا): بعد بناء الاستجابة في `search.service.ts` (على مسار إنشاء الكاش فقط)، يطلق fire-and-forget ويسجل `[search-shadow] comparison` لكل استعلام: مقارنة المعرفات المرتبة (`compareRailIds` المعاد استخدامها) مع مفاتيح الاستعلام المُجزأة (لا نص الاستعلام نفسه في السجلات)، و`goDurationMs` مقابل `expressDurationMs`.
3. لا تغيير على سلوك الإنتاج؛ العلم معطل، وExpress يبقى المرجع.

## التبديل (PR ب، لاحقًا)

- `GO_WORKER_SEARCH_ENABLED` يجعل Express يخدم من Go (تسلسل صفوف كامل، ليس معرفات فقط) مع رجوع فوري إلى Express عند أي خطأ — نفس نمط تبديل البند 12.
- التفعيل بعد سجلّ ظل نظيف، وقراره مع المستخدم.

## المخاطر والقيود

- **ضغط الاتصالات**: الخطة نفسها تحذر أن النقل «قد يلزم معه Aiven مدفوع أو PgBouncer لأنه ينقل ضغط اتصالات حقيقيًا». mb9x سيتحمل أثقل استعلام قراءة؛ حدود تجمع اتصالات Go تُضبط متحفظة، وأي قرار مدفوع يعود للمستخدم (لا بطاقة متاحة حاليًا).
- **مطابقة الفهرس الحرفية**: اختبار تكامل يقارن نتائج Go وExpress على عينة استعلامات ثابتة قبل الدمج، إضافة إلى سجل الظل.
- الذكاء (`analyzeSearchQuery`) يُنقل كدالة Go معادلة مع اختبارات وحدة على أمثلة عربية/إنجليزية.

## خطوات PR أ

1. `internal/search/` في Go: بناء الاستعلام + Haversine + الترتيبات السبعة + اختبارات وحدة على توليد SQL (goldens).
2. المعالج + التسجيل في server.go.
3. `searchShadow.ts` + الربط في `search.service.ts` + اختبارات jest.
4. التحقق المحلي: go build/vet/test، tsc، jest.
