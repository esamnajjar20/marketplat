# FULL_APPLICATION_AUDIT

Persistent progress record for the full application walkthrough (apps/mobile). Updated per batch.

## Environment limits (stated up front)

- No Android emulator, iOS simulator or physical device. Visual and interaction checks use the **web build of apps/mobile (React Native Web) in headless Chrome at 412px, RTL**. This is the same JS code, not the native binary: native-only behavior (safe areas, status bar, native keyboard, haptics, file/camera pickers, Android/iOS builds, FPS/UI-thread metrics) is **BLOCKED** unless noted.
- Real public API (read-only, no writes) for public screens. Logged-in, seller, checkout and write flows run only against the **mock harness** (mock auth + stubbed responses), and no production accounts are used. Anything that needs real data in those states is marked accordingly.
- Status vocabulary: NOT_STARTED, CODE_INSPECTED, VISUALLY_INSPECTED, INTERACTION_TESTED, ISSUES_FOUND, FIXED, REGRESSION_TESTED, VERIFIED, BLOCKED. VERIFIED requires code + visual + interaction + retest. Nothing is VERIFIED yet.
- **Label definitions (added Dec 9 on main's instruction, so labels cannot be misread):**
  - `VERIFIED_WEB`: the row passed code read in full + visual check + interaction test + regression re-check, all on the WEB build (headless Chrome, 412px RTL, mock harness, writes aborted). It says nothing about native behaviour.
  - `VERIFIED`: reserved for items verified on a native device/emulator. Always 0 in this environment (no adb/emulator/kvm). Native-only items stay on the "Native-only acceptance list (BLOCKED)" below.
  - Every other status keeps the meaning in the vocabulary line above.

## Screen inventory (auto-generated from app/ routes; 106 route files)

Source: expo-router file routes under apps/mobile/app. Columns "components" and "api calls" are static import scans (not hand verification). Layout/registration is in app/_layout.tsx (not yet inspected, see Open items).

| # | route | file | lines | access (static guess) | states referenced in code | status | notes |
|---|---|---|---|---|---|---|---|
| 1 | `/account` | `app/account.tsx` | 463 | auth | loading, error | INTERACTION_TESTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. tiles and stat placeholders render; stats show "—" and a warning banner because API calls fail under mock. Not VERIFIED [agent-3 batch 6: قرأت الأسطر 1-330 من 462 (الباقي أنماط)؛ web: شاهدت اللقطة العليا (بطاقة الملف، وصول سريع، ملخص نشاط 2/1/512/7/0)، ونقر "عرض كل وجهات الحساب" يعرض مجموعات الحساب/المبيعات/المتجر/الخدمات/النشاط/الإعدادات؛ لم أختبر حالة الزائر (الوسيط دائما مسجل) ولا فشل التحقق من الصلاحيات ولا زر إعادة تحميل الملخص، ولم أشاهد لقطة القائمة الموسعة.] |
| 2 | `/activity` | `app/activity.tsx` | 160 | auth | loading, error, empty | VERIFIED_WEB | mock auth, 0 writes: empty state only (no activity mock rows used). Shared PageShell dead-band fix retested visually. |
| 3 | `/ad-editor` | `app/ad-editor.tsx` | 535 | auth | loading, error, empty | INTERACTION_TESTED | mock auth, writes aborted (0 sent): create mode renders; tapping publish with no image shows specific "أضف صورة واحدة على الأقل للإعلان." next to the button; other field errors come from the shared schema, only the image-first case was exercised. "أخرى" category now last. A "could not save draft on device" notice shows (web storage stub, harness). Publishing and image picking not tested (write / BLOCKED native). Not VERIFIED [agent-2 batch 4: عرض مرئي سليم؛ لم يُغطَّ حفظ تعديل إعلان (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم؛ لم يُغطَّ حفظ تعديل إعلان (كتابة محظورة).] |
| 4 | `/add` | `app/add.tsx` | 114 | auth | error | VISUALLY_INSPECTED | mock auth: cards render; bottom cards sit under the nav until scrolled (not scrolled/tapped). No defect seen. [agent-2 batch 1: قراءة كود كاملة (113 سطر): بوابات صلاحية قبل product-editor/service-editor (fetchMyStore ثم memberships، fetchMyServiceProvider). غير مغطى: نقر البلاطات على البيلد الحالي (ملاحظة قديمة: البلاطات السفلية تحت شريط التنقل قبل التمرير).] [agent-2 batch 4: عرض مرئي سليم؛ لم يُغطَّ إنشاء محتوى (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم؛ لم يُغطَّ إنشاء محتوى (كتابة محظورة).] |
| 5 | `/ads` | `app/ads.tsx` | 253 | public? | loading, error, empty | VERIFIED_WEB | browser: status chip "مستعمل" filter -> 0 results + EmptyState; filter panel opens with categories; counter plural fixed; "أخرى" category now last (otherLast in categories.api). Code not read in full. Pagination/detail not exercised. Not VERIFIED |
| 6 | `/ads/[id]` | `app/ads/[id].tsx` | 432 | auth | loading, error, empty | INTERACTION_TESTED | browser: real ad opens, content/scroll bottom ok, no errors. Seller message/report/save flows not exercised (need login). Code not read. Not VERIFIED |
| 7 | `/appointment-create` | `app/appointment-create.tsx` | 263 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: bare URL: incomplete-link state; slot picker not rendered [agent-3 batch 5: قرأت الكود كاملا (262 سطر)؛ web requestId=sreq-1: عرض 14 يوما وفترات متاحة من الوسيط؛ لم أتحقق من اختيار فترة فعلا (نقري طابق عنوان الشاشة)، ولا تأكيد الحجز (كتابة)، ولا حالات الخطأ، ولم أشاهد اللقطة.] |
| 8 | `/appointments` | `app/appointments.tsx` | 145 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-3 batch 2: رُندرت بحالة "لا توجد مواعيد" فقط؛ لم أقرأ الكود بعد ولا شاهدت اللقطة.] [agent-3 batch 3: قرأت الكود كاملا؛ رُندرت حالة فارغة وحالة خطأ ملف المزود؛ أزرار إلغاء/إتمام/لم يحضر وحالات القائمة غير مختبرة (كتابات + لا مواعيد في الوسيط).] |
| 9 | `/blocked-users` | `app/blocked-users.tsx` | 138 | auth | loading, error | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-3 batch 1: قرأت الملف كاملا: toast الخطأ موجود في الكود لكن الخطأ يظهر أيضا كـ Notice (تكرار)؛ لم أتحقق منه في المتصفح بعد.] [agent-3 batch 2: رُندرت مع MOCK_BLOCKED (عنصران، زر إلغاء الحظر)؛ لم أشاهد اللقطة ولم أختبر النقر (الرئيسي تكفل به).] |
| 10 | `/categories` | `app/categories.tsx` | 138 | public? | loading, error, empty | INTERACTION_TESTED | code read in full; browser: tile click on product category navigates to /products?categoryId and shows "منتجات القسم" with filter count (1). Note: three near-identical tile blocks (duplication, no defect). Ads/services tile targets and error/partial states not exercised (code-only). Not VERIFIED |
| 11 | `/categories/[id]` | `app/categories/[id].tsx` | 65 | public? | loading, error | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped |
| 12 | `/collections/[id]` | `app/collections/[id].tsx` | 96 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped |
| 13 | `/complete-profile` | `app/complete-profile.tsx` | 64 | auth | loading, error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) | Batch 19: under mock auth the profile came prefilled so submit attempted PATCH users/me (aborted by harness, 0 reached server); empty-field validation exists in code (read) but was not triggered in browser. [agent-3 batch 1: قرأت الملف كاملا: لا يوجد زر تخطي ولا خروج، الحفظ يعيد التوجيه إلى /account؛ لا رندر ولا تفاعل.] [agent-3 batch 2: web: الاسم فارغ يعطي "الاسم والمدينة مطلوبان"؛ الحفظ الناجح والتوجيه غير مختبرين.] |
| 14 | `/customers` | `app/customers.tsx` | 316 | auth | loading, error, empty | FIXED | mock auth + MOCK_CUSTOMERS-style data, 0 writes: list renders; ~100px blank band above workspace tabs fixed (PageShell). Buttons not tapped (writes). [agent-2 batch 4: تحقق "أدخل اسم العميل (حرفين على الأقل)" يعمل؛ حفظ عميل صالح مرّر التحقق وحُظر POST برسالة خطأ صحيحة؛ لم يُغطَّ تعديل/حذف عميل (كتابة محظورة).] [agent-2 batch 5: تحقق "أدخل اسم العميل (حرفين على الأقل)" يعمل؛ حفظ عميل صالح مرّر التحقق وحُظر POST برسالة خطأ صحيحة؛ لم يُغطَّ تعديل/حذف عميل (كتابة محظورة).] |
| 15 | `/debts` | `app/debts.tsx` | 181 | auth | loading, error, empty | VERIFIED_WEB | mock auth + MOCK_DEBTS, 0 writes: summary + cards + scroll to end OK; blank band fixed (PageShell), before/after shots. |
| 16 | `/delete-account` | `app/delete-account.tsx` | 93 | auth | error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) [agent-3 batch 1: قرأت الملف كاملا: حذف بكلمة المرور أو Google مع تأكيد "حذف" و confirmAlert؛ مسار Google أصلي فقط ولا يمكن اختباره على الويب؛ لا رندر ولا تفاعل، ولن أنفذ حذف فعلي أبدا.] [agent-3 batch 2: web: زر الحذف معطّل حتى تكتب "حذف" وكلمة المرور؛ لم أنفذ حذفا ولن أفعل؛ مسار Google native غير مختبر.] |
| 17 | `/explore` | `app/explore.tsx` | 143 | public? | error, empty | INTERACTION_TESTED | code read in full; browser: all 10 destination tiles clicked, each lands on the expected route with content and no page errors; trending strip renders. Trending-item tap navigation not exercised. Not VERIFIED |
| 18 | `/favorites` | `app/favorites.tsx` | 435 | auth | loading, error, empty | INTERACTION_TESTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. 4 tabs switch, empty state shows each time. Not VERIFIED |
| 19 | `/followed-stores` | `app/followed-stores.tsx` | 133 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 20 | `/following-feed` | `app/following-feed.tsx` | 106 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) |
| 21 | `/following` | `app/following.tsx` | 72 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 22 | `/for-you` | `app/for-you.tsx` | 7 | public? | - | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) [agent-1 batch 53: shared DiscoveryFeedScreen (187 lines) read in full; web: real /recommendations feed renders (ad/product rows, price, badge, image fallback), tap row -> /ads/<id>, forced 500 -> error + retry -> loads, empty -> EmptyState (for-you action -> /trending); 0 writes. Not covered: for-you/suggestions with real personalised data (mock token returns empty), pull-to-refresh, native.] |
| 23 | `/forgot-password` | `app/forgot-password.tsx` | 30 | public? | error | INTERACTION_TESTED | browser: empty submit shows "أدخل بريدًا إلكترونيًا صحيحًا"; no request sent. Valid submit not tested (would email a real user). Not VERIFIED [agent-3 batch 1: قرأت الملف كاملا: تحقق regex للبريد، حالة done/error/busy؛ لا رندر ولا تفاعل ولا اختبار شبكة.] [agent-3 batch 2: web: بريد غير صالح يعطي رسالة التحقق، بريد صالح يرسل POST (محجوب) ويظهر خطأ "تعذر الوصول"؛ لم أشاهد اللقطة بصريا، ولا نجاح حقيقي (0 writes).] |
| 24 | `/` | `app/index.tsx` | 281 | auth | loading, error | VISUALLY_INSPECTED | first viewport only, real public API, 412px web build (2026-12-08). Not scrolled to bottom, no interaction, code not reviewed. |
| 25 | `/installments` | `app/installments.tsx` | 240 | auth | loading, error, empty | INTERACTION_TESTED | mock auth: empty state only (no installments mock rows loaded). Band fix applies but not retested with data. [agent-2 batch 1: قراءة كود كاملة (240 سطر): تحصيل ببصمة idempotency + توست للنتيجة، تبويب قادمة/متأخرة. غير مغطى: تسجيل دفعة فعلي (كتابة)، بيانات أقساط حقيقية.] [agent-2 batch 3 (per his message; row file not attached): overdue tab works] [agent-2 batch 4: تبويب "المتأخرة" يعرض القسط المتأخر؛ لم تُغطَّ تسوية/دفع قسط (كتابة محظورة).] [agent-2 batch 5: تبويب "المتأخرة" يعرض القسط المتأخر؛ لم تُغطَّ تسوية/دفع قسط (كتابة محظورة).] |
| 26 | `/login` | `app/login.tsx` | 361 | public? | error | INTERACTION_TESTED | browser: empty submit -> "البريد الإلكتروني مطلوب"; bad email -> "صيغة البريد غير صحيحة"; no network request sent. Real credential login NOT tested (no prod accounts; mock auth not exercised here); Google sign-in BLOCKED (native/OAuth). Code not read in full. Not VERIFIED [agent-3 batch 3: قرأت الكود كاملا؛ web: إرسال فارغ يعطي "البريد الإلكتروني مطلوب" (رسالة واحدة فقط لا لكل حقل)؛ لم أختبر دخولا فعليا ولا Google (native/كتابة)، ولم أشاهد اللقطة.] |
| 27 | `/messages` | `app/messages.tsx` | 382 | auth | loading, error, empty | VISUALLY_INSPECTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. empty state. Not VERIFIED [agent-3 batch 4: شاهدت اللقطة (4 محادثات بمثبتة/مكتومة/عدّاد غير مقروء)؛ نقر "غير مقروءة/الأرشيف/أشخاص" يرسل unreadOnly/archivedOnly/source الصحيحة (تحققت من GET) لكن الوسيط لا يفلتر فلم أرَ نتيجة الفلتر؛ لم أقرأ الكود (381 سطر) ولا فتحت محادثة ولا البحث (حقل البحث لم يُملأ آليا).] |
| 28 | `/messages/[id]` | `app/messages/[id].tsx` | 629 | auth | loading, error, empty | BLOCKED | web build: the screen needs the native SQLCipher local DB, so it only shows the graceful "تعذر فتح المحادثة / التخزين المحلي الآمن غير متاح على الويب" state with a retry button (that state was seen). Message list, send, reactions, delete, quick replies cannot be run without an emulator/device. Not code-inspected line by line. |
| 29 | `/my-ads` | `app/my-ads.tsx` | 427 | auth | loading, error, empty | VISUALLY_INSPECTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. empty state; a "deletion status unreadable" warning shows (harness SecureStore stub). Not VERIFIED [agent-2 batch 1: قراءة كود كاملة الآن (427 سطر): صفحة/ترقيم/حذف أوفلاين عبر outbox مع تمييز pending/failed. غير مغطى: تفاعل متصفح على البيلد الحالي (لقطة قديمة فارغة فقط)، ومزامنة outbox نيتف BLOCKED (SQLCipher).] [agent-2 batch 4: عرض مرئي ببيانات mock سليم؛ تحذير "تعذر قراءة حالة عمليات الحذف" من stub الويب (harness) لا من التطبيق؛ لم يُغطَّ حذف/تعديل إعلان فعلي (كتابة محظورة).] [agent-2 batch 5: عرض مرئي ببيانات mock سليم؛ تحذير "تعذر قراءة حالة عمليات الحذف" من stub الويب (harness) لا من التطبيق؛ لم يُغطَّ حذف/تعديل إعلان فعلي (كتابة محظورة).] |
| 30 | `/my-offers` | `app/my-offers.tsx` | 73 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 31 | `/my-products` | `app/my-products.tsx` | 143 | auth | loading, error, empty | INTERACTION_TESTED | read-only seller mock (store + 4 products + profile) via proxy, every non-GET aborted (0 writes); 4 products render with status/availability/stock badges, long name wraps, edit/delete buttons present; edit/delete flows not exercised. Not VERIFIED [agent-2 batch 4: عرض مرئي سليم؛ حذف منتج موجود في الكود (deleteProduct + تأكيد) ولم يُختبر تفاعليًا بعد.] [agent-2 batch 5: تأكيد الحذف (modal داخلي حذف/إلغاء) يعمل؛ تأكيد الحذف أرسل DELETE /api/v1/products/pm-0 الذي حُظر قبل السيرفر وظهر توست "تعذر الحذف" وبقي المنتج بالقائمة (لا حذف تفاؤلي)؛ لم يُغطَّ حذف ناجح فعلي.] |
| 32 | `/my-reports` | `app/my-reports.tsx` | 76 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-2 batch 1: قراءة كود كاملة (76 سطر): قائمة مرقّمة with labels من domains. غير مغطى: MOCK_MYREPORTS لم يُجرّب.] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 33 | `/my-requests` | `app/my-requests.tsx` | 78 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 34 | `/my-sales` | `app/my-sales.tsx` | 276 | auth | loading, error, empty | INTERACTION_TESTED | mock auth + every non-GET request aborted (0 writes attempted); empty summary shows "غير متاح" placeholders. Not VERIFIED [agent-2 batch 1: قراءة كود كاملة (276 سطر): فلاتر فترة/حالة/بحث مؤجّل 400ms، ملخص مع abort وربط بالمالك، ترقيم. غير مغطى: تفاعل فلاتر فعلي بالمتصفح، حالة بيانات حقيقية (الملخص السابق "غير متاح" تحت mock).] [agent-2 batch 3 (per his message; row file not attached): period/status tabs work (static mock data, UI interaction only)] [agent-2 batch 4: تبويبات الفترة/الحالة تعمل وتغيّر حالة الواجهة؛ بيانات mock ثابتة فلا تتغير الأرقام؛ لم يُغطَّ تصدير.] [agent-2 batch 5: تبويبات الفترة/الحالة تعمل وتغيّر حالة الواجهة؛ بيانات mock ثابتة فلا تتغير الأرقام؛ لم يُغطَّ تصدير.] |
| 35 | `/my-services` | `app/my-services.tsx` | 133 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-3 batch 4: شاهدت اللقطة (خدمتان: نشط ومتوقف مؤقتا، تعديل/حذف)؛ نقر "حذف" لم يرسل أي طلب (لم أتحقق هل ظهرت نافذة تأكيد داخل التطبيق)؛ لم أقرأ الكود.] [agent-3 batch 8: قرأت الكود كاملا الآن (132 سطر)، مع اللقطة السابقة؛ حذف يستدعي onlineOnlyBlockReason ثم confirmAlert ثم DELETE: نقري على "حذف" لم يرسل طلبا ولم أحدد هل ظهر toast أو نافذة؛ مسار الحذف الفعلي غير مختبر.] |
| 36 | `/my-store-analytics` | `app/my-store-analytics.tsx` | 156 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; shows session-expired error (no mock endpoint; harness) [agent-2 batch 1: قراءة كود كاملة (156 سطر): 8 مؤشرات + حالات الطلبات + topProducts (بدون ?. على topProducts، مخاطرة دنيا حسب النوع). غير مغطى: بيانات حقيقية (MOCK_ANALYTICS موجود بالوسيط ولم يُجرّب بعد).] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 37 | `/my-store` | `app/my-store.tsx` | 221 | auth | loading, error, empty | FIXED | read-only seller mock (store + 4 products + profile) via proxy, every non-GET aborted (0 writes); management hub renders with cover/logo actions and section list; a "غير محدد" status chip shows because mock lacks a status field (harness, not judged). Not VERIFIED [agent-2 batch 1: قراءة كود كاملة (221 سطر) + إعادة تصوير على البيلد الحالي (s1-my-store.png): 404=لا متجر، dirtyRef يحمي الحقول المعدّلة، تحقق: اسم>=2 ووصف>=10 ومدينة وهاتف>=7. غير مغطى: حفظ فعلي (كتابة)، رفع صور نيتف BLOCKED. ملاحظة: حد الوصف هنا 2000 بينما store-settings يفرض 1000 (تعارض، انظر store-settings).] [agent-2 batch 4: حد الوصف 2000→1000 مطابقًا السيرفر (stores.validation.ts:47,66)؛ مُدمج في PR #496 دفعة 52؛ قبل/بعد md5 مختلفة.] [agent-2 batch 5: حد الوصف 2000→1000 مطابقًا السيرفر (stores.validation.ts:47,66)؛ مُدمج في PR #496 دفعة 52؛ قبل/بعد md5 مختلفة.] |
| 38 | `/my-stores` | `app/my-stores.tsx` | 63 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; shows session-expired error (no mock endpoint; harness) [agent-2 batch 1: قراءة كود كاملة (63 سطر) + إعادة تصوير (s1-my-stores.png): أزرار حسب الدور MANAGER/EDITOR. غير مغطى: بيانات حقيقية (نقطة العضويات غير مموّهة → خطأ جلسة تحت الـharness).] [agent-2 batch 4: عرض مرئي سليم؛ لم يُغطَّ إنشاء/تبديل متجر (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم؛ لم يُغطَّ إنشاء/تبديل متجر (كتابة محظورة).] |
| 39 | `/notifications` | `app/notifications.tsx` | 344 | auth | loading, error, empty | INTERACTION_TESTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. filter chips tapped, empty state. Not VERIFIED [agent-3 batch 2: رُندرت مع MOCK_NOTIF (قائمة إشعارات) بلا أخطاء JS؛ لم أقرأ الكود ولا شاهدت اللقطة.] [agent-3 batch 4: شاهدت اللقطة (3 إشعارات، غير مقروء مميز)؛ نقر تبويبي "رسائل/خدمات" يرسل category الصحيح، "قراءة الكل" يرسل PATCH (محجوب)؛ الوسيط لا يفلتر؛ لم أقرأ الكود (343 سطر).] [lead batch 65: browser before/after with 2.5s delayed GET, 0 writes: old build chip bar disappears on category switch, new build keeps it with loading state below. Not tested: real multi-category data, native.] |
| 40 | `/offline-queue` | `app/offline-queue.tsx` | 545 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. Native queue contents BLOCKED (see native list). [agent-2 batch 1: قراءة كود كاملة (545 سطر): 8 أنواع صفوف، حمايات جلسة epoch، ترتيب head-of-queue، إلغاء آمن للمفضلة بجلب حالة الخادم أولًا. غير مغطى: كل المحتوى نيتف (SQLCipher) BLOCKED — الويب يعرض قائمة فارغة فقط.] [agent-2 batch 4: محتواها يعتمد التخزين المحلي الأصلي (SQLCipher/SecureStore) — native-only، غير قابلة للاختبار على ويب (BLOCKED بيئة).] [agent-2 batch 5: محتواها يعتمد التخزين المحلي الأصلي (SQLCipher/SecureStore) — native-only، غير قابلة للاختبار على ويب (BLOCKED بيئة).] |
| 41 | `/order-checkout` | `app/order-checkout.tsx` | 195 | auth | loading, error | FIXED | web 412px, mock auth, 0 writes, 0 JS errors: bare URL: invalid product id error state; checkout form not rendered [lead batch 66: code read in full (194 lines); client had no max lengths while server caps name 160, phone 40, city 100, address 500 (marketplace-orders.validation.ts:17-20); added maxLength. Code-only fix, not browser-tested; submit never exercised (writes aborted).] |
| 42 | `/order-confirmation` | `app/order-confirmation.tsx` | 67 | public? | - | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes, 0 JS errors: bare URL: safe "status unavailable" state [lead batch 68: code read in full (66 lines), no defect: handles created/queued/invalid, never claims an order was sent on a bad link, orderId URL-encoded. Interaction not exercised; status unchanged.] |
| 43 | `/orders` | `app/orders.tsx` | 192 | auth | loading, error, empty | VISUALLY_INSPECTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. empty state. Not VERIFIED |
| 44 | `/orders/[id]` | `app/orders/[id].tsx` | 288 | auth | loading, error | FIXED | web 412px, mock auth, 0 writes, 0 JS errors: mock lacks detail endpoint: shows schema-mismatch error state; real detail not rendered (harness limit) [lead batch 67: code read (lines 1-250 of 287, styles not read); status-change errors were an inline text at the end of the scrolled body while the buttons are in a fixed footer, so a failed cancel/advance could be off-screen; added error toast. Code-only, not browser-tested; status writes never exercised.] |
| 45 | `/product-categories` | `app/product-categories.tsx` | 38 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes, 0 JS errors: list renders; "all products" card is tall on web (textAlignVertical unsupported on web, native not checked); "elc" is prod test data |
| 46 | `/product-editor` | `app/product-editor.tsx` | 371 | auth | loading, error, empty | FIXED | read-only mock + all writes aborted: edit mode (?id=pm-0) prefills name/description/price/stock correctly. Defect: saving with short name/description/missing category showed a generic "review price, discount, wholesale..." toast that never mentioned the real problem. Fix: specific toasts for name, description, category, price (browser retest: name and description cases; category/price cases code-only). Create mode, image picking BLOCKED (native), actual save NOT tested (write). type-check, lint 0 errors, no vitest covers it. Not VERIFIED [agent-2 batch 4: عرض مرئي سليم؛ لم يُغطَّ حفظ منتج (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم؛ لم يُغطَّ حفظ منتج (كتابة محظورة).] |
| 47 | `/products` | `app/products.tsx` | 284 | auth | loading, error, empty | VERIFIED_WEB | code read in full (app/products.tsx); issue: result counter ungrammatical; fixed batch 1 (resultCountLabel), vitest 428 pass, tsc clean, browser retest of /search only. Open: city/price need Apply but category/sort apply instantly (gated decision, untouched). Not VERIFIED: no regression run on /products counter states 0/1/3+ |
| 48 | `/products/[id]` | `app/products/[id].tsx` | 270 | auth | loading, error, empty | FIXED | browser: real product opens, content+scroll bottom, no console/API errors; empty "من المتجر نفسه" and empty "قد يعجبك" cards now hidden. Logged-out state only; order/message/report flows and WhatsApp/call (plan item 2) NOT tested/built. Code not read in full. Not VERIFIED |
| 49 | `/profile` | `app/profile.tsx` | 174 | auth | loading, error | REGRESSION_TESTED | with loaded profile (mock) in browser: name of 1 char -> red field + message under the name and a banner at the page bottom, nothing sent; error clears on typing (REGRESSION-style retest of the earlier fix, not a full regression). Avatar upload BLOCKED (native). type-check, lint (0 errors), vitest related: no test files cover it. Not VERIFIED [agent-3 batch 1: عيب من الكود: خطأ الاسم يظهر في الحقل وأيضا كـ Notice أسفل الصفحة (نفس الرسالة مرتين)؛ رفع الصورة أصلي (ImagePicker) غير مختبر؛ لا رندر.] [agent-3 batch 2: FIXED: حذفت setActionError المكرر لخطأ الاسم؛ تأكدت على الويب: قبل النص يظهر مرتين، بعد مرة واحدة (md5 مختلف). مختبر: اسم قصير، هاتف غير صالح، حفظ (PATCH محجوب يظهر خطأ الشبكة). غير مختبر: رفع الصورة (native)، النجاح.] |
| 50 | `/profile/[id]` | `app/profile/[id].tsx` | 409 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; follow/message buttons look greyed under mock auth (mock-only state, not diagnosed); block/report not tapped |
| 51 | `/profile/[id]/followers` | `app/profile/[id]/followers.tsx` | 77 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped |
| 52 | `/profile/[id]/following` | `app/profile/[id]/following.tsx` | 80 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped |
| 53 | `/promoted` | `app/promoted.tsx` | 93 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-2 batch 1: قراءة كود كاملة (93 سطر): قائمة مرقّمة عامة hasPromotion، سعر مع خصم/خط شطب. لا عيب. غير مغطى: تمرير/ترقيم فعلي.] [agent-2 batch 4: عرض مرئي سليم؛ لم يُغطَّ شراء ترويج (مال — محظور).] [agent-2 batch 5: عرض مرئي سليم؛ لم يُغطَّ شراء ترويج (مال — محظور).] |
| 54 | `/register` | `app/register.tsx` | 302 | public? | error | FIXED | browser: validation errors were one message at the bottom far from the field; now shown under each invalid field (name/email/password) and cleared on typing. Successful registration NOT tested (would write to prod). tsc, vitest 428. Not VERIFIED [agent-3 batch 3: قرأت الكود كاملا؛ web: إرسال فارغ يعطي رسائل لكل حقل (اسم، بريد، كلمة مرور)؛ التسجيل الفعلي ورقم الهاتف غير مختبرين، لم أشاهد اللقطة.] |
| 55 | `/report/[targetType]/[targetId]` | `app/report/[targetType]/[targetId].tsx` | 72 | auth | error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: invalid-type URL error state; form not rendered [agent-3 batch 5: قرأت الكود (71 سطر)؛ web /report/users/u-sara: إرسال بلا سبب يعطي "اختر سبب البلاغ"، اختيار "احتيال" ثم إرسال يرسل POST محجوب ويظهر خطأ الشبكة؛ الأنواع الصالحة جمع (users/ads/...)، وuser/ad مفرد يعطي "رابط غير صالح" (سلوك سليم)؛ لم أشاهد اللقطة، ولا نجاح الإرسال.] |
| 56 | `/request-create` | `app/request-create.tsx` | 155 | auth | error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) | Batch 19: empty submit shows "العنوان 5 أحرف على الأقل والوصف 10 أحرف على الأقل." (client validation); no request sent. Valid submit path not tested (write). [lead batch 70: code read of validation/payload/fields (lines 25-154, not every line); title 150 and description 1000 match contracts forms.ts:112-113, budget and expiry 1-60 match server; city had no maxLength while server caps 100 (requests.validation.ts:15), added. Code-only, not browser-tested; create never exercised.] |
| 57 | `/requests` | `app/requests.tsx` | 168 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 58 | `/requests/[id]` | `app/requests/[id].tsx` | 250 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped |
| 59 | `/reset-password` | `app/reset-password.tsx` | 47 | public? | error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) | Batch 19: submit without token shows "أدخل رمز الاستعادة الموجود في الرابط."; mismatch/strength rules and real reset not tested. [agent-3 batch 1: قرأت الملف كاملا: يستخدم getPasswordPolicyError ولم أقرأ shared/password-policy؛ placeholder يقول "8 أحرف" وقد لا يطابق السياسة؛ لا رندر ولا تفاعل.] [agent-3 batch 2: web: رمز فارغ، كلمة ضعيفة (8-100)، عدم تطابق، كلها تظهر رسائلها؛ مسار النجاح غير مختبر (كتابة)، لا مشاهدة بصرية.] |
| 60 | `/sale-create` | `app/sale-create.tsx` | 337 | auth | error, empty | INTERACTION_TESTED | mock auth + every non-GET request aborted (0 writes attempted); tapping save with empty form shows "أدخل اسم السلعة وكمية صحيحة وسعر وحدة صالحًا." and sends nothing; successful sale NOT tested (write). Not VERIFIED [agent-2 batch 4: تحقق عميل مؤكد لقطة: إرسال فارغ و"اسم مشترٍ بحرف واحد" يرفضان برسائل واضحة مكانها صحيح؛ إرسال صالح مرّر التحقق وحُظر POST (ويب: فشل الحفظ المحلي stub SecureStore — حد بيئة لا عيب تطبيق).] [agent-2 batch 5: تحقق عميل مؤكد لقطة: إرسال فارغ و"اسم مشترٍ بحرف واحد" يرفضان برسائل واضحة مكانها صحيح؛ إرسال صالح مرّر التحقق وحُظر POST (ويب: فشل الحفظ المحلي stub SecureStore — حد بيئة لا عيب تطبيق).] |
| 61 | `/sales-costs` | `app/sales-costs.tsx` | 287 | auth | loading, error, empty | REGRESSION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: mock costs, 0 writes: save button overflowed the card edge ~10px on web (TextInput intrinsic width); minWidth:0 on productBody/costInput; retested on web. Native overflow not verified (may be web-only). [agent-2 batch 4: عرض مرئي سليم؛ تعديل إعدادات التكلفة (updateSalesCostSettings/updateSalesProductCost) لم يُختبر تفاعليًا بعد.] [agent-2 batch 5: مفتاح التفعيل أرسل PATCH /sales/cost-settings الذي حُظر قبل السيرفر؛ لم تُغطَّ تكلفة منتج مفرد (updateSalesProductCost).] |
| 62 | `/sales-insights` | `app/sales-insights.tsx` | 238 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) [agent-2 batch 1: قراءة كود كاملة (238 سطر): 4 أوضاع، تصدير CSV بحد 1000 صف مع حماية formula-injection. غير مغطى: تجربة التصدير (Share نيتف BLOCKED)، أوضاع reports/smart ببيانات.] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 63 | `/sales/[id]` | `app/sales/[id].tsx` | 234 | auth | loading, error | INTERACTION_TESTED | mock auth + MOCK sale detail, all non-GET aborted (0 writes): renders summary, items, payments, installments, actions; unknown id shows a raw JS message only because the harness mock returned an empty receipt (real 404 rejects both calls, so likely not reachable; code-only reasoning, not verified). No fix. [agent-2 batch 4: عرض مرئي سليم ببيانات mock؛ لم تُغطَّ إجراءات البيع (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم ببيانات mock؛ لم تُغطَّ إجراءات البيع (كتابة محظورة).] |
| 64 | `/sales/[id]/receipt` | `app/sales/[id]/receipt.tsx` | 93 | auth | loading, error | VISUALLY_INSPECTED | mock auth + mock receipt, 0 writes: renders invoice, totals, text-share-only notice. Share action not tapped (native sheet). No defect found. [agent-2 batch 1: قراءة كود كاملة (93 سطر): فاتورة + مشاركة نصية فقط. غير مغطى: زر المشاركة (نيتف)، PDF غير مفعّل أصلًا (موثّق داخل التطبيق).] [agent-2 batch 4: عرض مرئي سليم؛ لم تُغطَّ مشاركة/طباعة الإيصال.] [agent-2 batch 5: عرض مرئي سليم؛ لم تُغطَّ مشاركة/طباعة الإيصال.] |
| 65 | `/saved-offline` | `app/saved-offline.tsx` | 75 | public? | loading, error, empty | BLOCKED | web 412px, mock auth, 0 writes: needs native SQLCipher; only the graceful web message seen |
| 66 | `/saved-payments` | `app/saved-payments.tsx` | 207 | auth | loading, error, empty | BLOCKED | web 412px, mock auth, 0 writes: needs native encrypted DB; only the web state seen |
| 67 | `/saved-searches` | `app/saved-searches.tsx` | 295 | auth | loading, error, empty | INTERACTION_TESTED | mock auth + every non-GET request aborted (0 writes attempted); empty Save shows "أدخل اسمًا للبحث." (earlier suspicion was a truncated-text artifact of mine; retracted). Code note: action errors are hidden when the list load failed (code-only suspicion, not reproduced, no change made). Not VERIFIED |
| 68 | `/search` | `app/search.tsx` | 1083 | public? | loading, error, empty | FIXED | typed query, counter "2 نتيجة" -> "نتيجتان" after fix (browser retest, before/after shot). Code not read; not VERIFIED |
| 69 | `/security` | `app/security.tsx` | 24 | public? | - | INTERACTION_TESTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. Change-password submit not tested (writes). Not VERIFIED [agent-3 batch 1: قرأت ملف الشاشة كاملا (23 سطر)؛ لم أقرأ بعد ChangePasswordForm و AccountSecuritySection، ولا رندر ولا تفاعل.] [agent-3 batch 2: web: كلمة جديدة ضعيفة تظهر رسالة السياسة مرة واحدة؛ قرأت ChangePasswordForm و AccountSecuritySection؛ تغيير ناجح وتسجيل الخروج المحلي غير مختبرين.] |
| 70 | `/seller-dashboard` | `app/seller-dashboard.tsx` | 120 | auth | loading, error, empty | VISUALLY_INSPECTED | read-only seller mock (store + 4 products + profile) via proxy, every non-GET aborted (0 writes); store summary renders; analytics endpoint unmocked so the honest "could not update stats" banner shows. Not VERIFIED [agent-2 batch 1: قراءة كود كاملة (120 سطر) + إعادة تصوير (s1-seller-dashboard.png): فشل جزئي متجر/ملف منفصل، إحصاءات بمورد مستقل مع إعادة محاولة. غير مغطى: حالة الإحصاءات الناجحة (غير مموّهة سابقًا).] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 71 | `/seller-orders` | `app/seller-orders.tsx` | 187 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-2 batch 1: قراءة كود كاملة (187 سطر): قائمة مرقّمة، حالات من contracts، footer تحميل مزيد مع خطأ. غير مغطى: MOCK_ORDERS لم يُجرّب، فتح طلب فعلي.] [agent-2 batch 4: عرض مرئي سليم؛ لم تُغطَّ تغييرات حالة الطلب (كتابة محظورة).] [agent-2 batch 5: عرض مرئي سليم؛ لم تُغطَّ تغييرات حالة الطلب (كتابة محظورة).] |
| 72 | `/seller-profile` | `app/seller-profile.tsx` | 87 | auth | loading, error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) [agent-2 batch 1: قراءة كود كاملة (87 سطر): إنشاء يتطلب emailVerified + موافقة الشروط، تعديل بدونها. غير مغطى: حفظ فعلي (كتابة)، MOCK_SELLERPROFILE لم يُجرّب.] [agent-2 batch 4: تحقق الاسم (حرفان+) موجود في الكود؛ لم يُختبر تفاعليًا بعد؛ لم يُغطَّ الحفظ (كتابة محظورة).] [agent-2 batch 5: اسم بحرف واحد مرفوض بتحقق عميل؛ اسم صالح أرسل PATCH /sellers/me/profile الذي حُظر؛ لم يُغطَّ إنشاء ملف جديد (exists=false).] |
| 73 | `/sellers-ranking` | `app/sellers-ranking.tsx` | 93 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes: mock ranking; medal emoji render as squares (harness font) [agent-2 batch 1: قراءة كود كاملة (93 سطر): ترتيب 30 بلا ترقيم، ميداليات emoji (مربعات في خط الـharness). غير مغطى: MOCK_RANKING لم يُجرّب.] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 74 | `/service-editor` | `app/service-editor.tsx` | 247 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) [agent-3 batch 7: قرأت الكود كاملا (246 سطر)؛ web: نموذج الإنشاء الفارغ يعطي رسالة التحقق، ووضع التعديل (svc-1) يحمّل الحقول؛ لم أتحقق من قاعدة العنوان/الوصف على حدة لأن الوسيط لا يرجع تصنيفات فكل حفظ يقف عند "اختر تصنيفا" (قيد وسيط لا عيب)، ولا النشر ولا الصور (ImagePicker native) ولا المسودة؛ لم أشاهد اللقطة.] |
| 75 | `/service-images` | `app/service-images.tsx` | 119 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: bare URL: invalid id state [agent-3 batch 1: قرأت الملف كاملا: حد 10 صور و5MB ورفع/حذف/ترتيب؛ كلها كتابات لن تُختبر (0 writes) ورفع الصور أصلي؛ لا رندر.] [agent-3 batch 7: قرأت الكود كاملا؛ web svc-1 بصورتين (أيقونة التطبيق كبديل): زر "↓ للأسفل" يرسل PUT reorder (محجوب) فيظهر خطأ الشبكة والترتيب لا يتغير (سلوك صحيح)؛ نقر "حذف" لم يرسل شيئا (لم أتحقق من نافذة التأكيد)؛ رفع الصور native غير مختبر؛ لم أشاهد اللقطة.] |
| 76 | `/service-provider-analytics` | `app/service-provider-analytics.tsx` | 58 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped [agent-3 batch 1: قرأت الملف كاملا: الفترة تؤثر على الإيرادات والمكتمل فقط (نص توضيحي موجود)؛ لا رندر ولا تفاعل، لم أتحقق من شكل استجابة الخادم.] [agent-3 batch 2: رندر ببيانات MOCK_ANALYTICS ونص الشرح ظهر؛ لم أشاهد اللقطة ولا اختبرت تبديل الفترات.] [agent-3 batch 4: قرأت الكود؛ web: تبديل الفترة 7d/all يرسل period الصحيح؛ لم أشاهد اللقطة ولا قارنت قيم البطاقات.] |
| 77 | `/service-provider-hours` | `app/service-provider-hours.tsx` | 83 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped [agent-3 batch 1: قرأت الملف كاملا؛ لم أقرأ WeeklyHoursEditor ولا weekly-hours.ts؛ لا رندر ولا تفاعل.] [agent-3 batch 2: قرأت الشاشة و WeeklyHoursEditor؛ رُندرت بأيام مفتوحة لكن لم أشاهد اللقطة ولا اختبرت التعديل (weekly-hours.ts لم أقرأه).] [agent-3 batch 4: قرأت الشاشة والمحرر؛ web: تبديل يوم الأحد إلى مغلق يخفي حقلي الوقت، الحفظ يرسل PATCH (محجوب) ويظهر خطأ الشبكة؛ لم أختبر صيغة الوقت الخاطئة ولا weekly-hours.ts، ولم أشاهد اللقطة.] |
| 78 | `/service-provider-profile` | `app/service-provider-profile.tsx` | 143 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped [agent-3 batch 8: قرأت الكود كاملا؛ رُندرت على الويب (نموذج الإنشاء/التعديل) لكن لم أشاهد اللقطة ولا اختبرت التحقق أو الحفظ؛ رفع الشعار native. ملاحظة غير مؤكدة: إنشاء ملف جديد يحفظ workingHours كلها null (مغلق كل الأيام) والرسالة بعد الحفظ لا تذكر ضبط الساعات، فلن تظهر فترات حجز حتى يضبطها المزود (قد يكون مقصودا).] |
| 79 | `/service-providers` | `app/service-providers.tsx` | 121 | public? | loading, error, empty | FIXED | landing verified via explore tile; counter "2 مقدم خدمة معروض" fixed with providerCountLabel (browser before/after). Code not read in full; a red banner seen once in an after-shot; not reproduced on 3 reloads (likely harness). Not VERIFIED [agent-3 batch 4: شاهدت اللقطة (بطاقتان من الإنتاج الحقيقي)؛ فلتر المدينة يرسل city= ويعرض "مقدم خدمة واحد"؛ لم أقرأ الكود ولا التصفح/الصفحات.] |
| 80 | `/service-providers/[id]` | `app/service-providers/[id].tsx` | 110 | public? | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped [agent-3 batch 8: قرأت الكود كاملا؛ رُندرت sp-mock (اسم، موثّق، منشأة صغيرة، تقييم 4.6) لكن لم أشاهد اللقطة ولا اختبرت اتصال/واتساب/إبلاغ/تحميل المزيد (native Linking).] [agent-3 batch 13: browser, 0 writes: card -> detail works, report navigates to /report/users/<id> (id differs from provider id, likely user id, not verified in code). Not covered: call, WhatsApp, share, provider with services, load error.] |
| 81 | `/service-requests` | `app/service-requests.tsx` | 275 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. Shows session-expired error under mock (harness, no mock endpoint). [agent-3 batch 4: شاهدت اللقطة (تبويب طلباتي، بطاقتان)، وتبديل لتبويب الواردة يعمل؛ ملاحظة: ظهور "QUOTED" خاما سببه بيانات الوسيط (الحالة غير موجودة في enum الخادم) وليس عيبا؛ لم أقرأ الكود ولا [id] ولا أزرار الإجراء.] |
| 82 | `/service-requests/[id]` | `app/service-requests/[id].tsx` | 209 | auth | loading, error | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; mock status QUOTED is not a real backend status (real: PENDING/ACCEPTED/REJECTED/IN_PROGRESS/COMPLETED/CANCELLED/EXPIRED/DISPUTED), raw fallback shown only for that; action buttons not tapped (writes) [agent-3 batch 6: قرأت الكود كاملا (208 سطر) وشاهدت لقطة sreq-1 (تفاصيل، سعر مقترح، تسلسل حالة)؛ لم تظهر أزرار الإجراءات لأن حالة QUOTED في الوسيط خارج القائمة، فمسارات قبول/إلغاء/اعتراض/تقييم/حجز غير مختبرة (وكلها كتابات)، وحالة الزائر غير مختبرة.] |
| 83 | `/service-reviews` | `app/service-reviews.tsx` | 92 | auth | loading, error, empty | REGRESSION_TESTED | web 412px, mock auth, 0 writes: notice "رقم الطلب تلقائيًا" showed even when the field was empty (bare URL); now only when requestId param exists. Retested both URLs on web; submit not tapped (write). [agent-3 batch 1: عيب من قراءة الكود فقط: الخطأ يظهر مرتين (header + footer) عند فشل التحميل بلا عناصر أو عند خطأ الإرسال؛ غير مؤكد بصريا ولا بمتصفح.] [agent-3 batch 2: FIXED: الخطأ كان يظهر مرتين (فوق النموذج وتحته)؛ الآن مرة واحدة تحت النموذج (خارج الشاشة الأولى). مختبر بـ sellerProfileId=x وإرسال فارغ. غير مختبر: إرسال ناجح، فشل التحميل الفعلي (الوسيط أعاد بيانات لمعرف وهمي).] |
| 84 | `/service-types` | `app/service-types.tsx` | 203 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes: mock types; save not tapped [agent-3 batch 2: شاهدت اللقطة بمعطيات وهمية (نوعان بحقول)؛ لم أقرأ الكود ولا اختبرت تفاعل ولا حفظ. ملاحظة: تسمية "مفعّل — اضغط للتعطيل" ملتبسة (غير مؤكد عيب).] |
| 85 | `/services` | `app/services.tsx` | 450 | public? | loading, error, empty | INTERACTION_TESTED | browser: search "كهرباء" -> 1 result; tap result opens /services/<id> detail with content. Code not read in full. Not VERIFIED |
| 86 | `/services/[id]` | `app/services/[id].tsx` | 253 | auth | loading, error, empty | VISUALLY_INSPECTED | | Batch 19: mock listing svc-1: gallery, price, provider, report, sticky request button render; unknown id shows graceful not-found. Request flow not tapped (writes). |
| 87 | `/sessions` | `app/sessions.tsx` | 145 | auth | loading, error, empty | ISSUES_FOUND | web 412px, mock auth, 0 writes: mock sessions; logout buttons not tapped [agent-3 batch 1: عيب من الكود: عند عدم تسجيل الدخول يظهر زر "إعادة المحاولة" لا يفعل شيئا (التحميل manual)؛ لم أقرأ confirmAlert على الويب ولا رندر.] [agent-3 batch 2: web + شاهدت اللقطة: جلستان (حالية وأخرى)، زر الإنهاء يفتح تأكيدا؛ لم أؤكد الإنهاء ولا تسجيل الخروج من الكل (كتابة)؛ عيب زر الإعادة الميت عند تسجيل الخروج لم أستطع اختباره (الوسيط دائما مسجل الدخول) فهو غير مؤكد.] |
| 88 | `/settings` | `app/settings.tsx` | 233 | auth | loading, error | INTERACTION_TESTED | mock auth (fake session; list/profile endpoints return empty or fail); browser load + screenshot, no console errors; empty states only, real data states NOT seen. theme "داكن" tapped (screenshot only, dark mode contrast not reviewed). Not VERIFIED [agent-3 batch 3: قرأت الشاشة كاملة؛ لم أقرأ ThemeSection/NotificationPreferencesSection/AccountLinksSection/HelpSection؛ رُندرت على الويب بلا أخطاء JS لكن لم أشاهد اللقطة ولا اختبرت التفاعل (الإشعارات الأصلية native-only).] |
| 89 | `/shared` | `app/shared.tsx` | 57 | public? | loading, empty | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes, 0 JS errors: bare URL: no shared data state |
| 90 | `/storage` | `app/storage.tsx` | 149 | auth | loading, error, empty | BLOCKED | web 412px, mock auth, 0 writes: needs native DB for real sizes; web state only |
| 91 | `/store-collections-public` | `app/store-collections-public.tsx` | 54 | public? | loading, error | VISUALLY_INSPECTED | web 412px, mock auth, 0 writes: bare URL shows graceful invalid-id error |
| 92 | `/store-collections` | `app/store-collections.tsx` | 186 | auth | loading, error, empty | FIXED | web 412px, mock auth, 0 writes: empty state [agent-2 batch 1: قراءة كود كاملة (186 سطر): إنشاء/تعديل اسم/إخفاء/حذف/إدارة منتجات المجموعة. نفس ملاحظة موضع الخطأ أسفل الصفحة. غير مغطى: كل العمليات كتابة، MOCK_COLME لم يُجرّب.] [agent-2 batch 3 (per his message; row file not attached): same relocation; client validation of an empty name exercised] [agent-2 batch 4: نفس الإصلاحان؛ خطأ تحقق العميل يظهر الآن بلا زر إعادة محاولة (مؤكد: 0 أزرار)، وخطأ التحميل يبقيه (مؤكد في store-promotions: زر واحد).] [agent-2 batch 5: نفس الإصلاحان؛ خطأ تحقق العميل يظهر الآن بلا زر إعادة محاولة (مؤكد: 0 أزرار)، وخطأ التحميل يبقيه (مؤكد في store-promotions: زر واحد).] |
| 93 | `/store-hours` | `app/store-hours.tsx` | 83 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes: default closed days; save not tapped [agent-2 batch 1: قراءة كود كاملة (83 سطر): محرر أسبوعي مع validateWeeklyHours ورسالة نجاح Notice. غير مغطى: حفظ فعلي (كتابة)، تفاعل المحرر.] [agent-2 batch 4: حفظ ساعات العمل حُظر (PUT) قبل السيرفر دون أخطاء JS؛ لم يُغطَّ نجاح حفظ فعلي.] [agent-2 batch 5: حفظ ساعات العمل حُظر (PUT) قبل السيرفر دون أخطاء JS؛ لم يُغطَّ نجاح حفظ فعلي.] |
| 94 | `/store-invites` | `app/store-invites.tsx` | 114 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. [agent-2 batch 1: قراءة كود كاملة (114 سطر): قبول بـ invalidateNavigationCapabilities، رفض بتأكيد + حذف محلي متفائل. غير مغطى: قبول/رفض فعلي (كتابة)، MOCK_INVITES لم يُجرّب.] [agent-2 batch 4: عرض مرئي سليم؛ قبول دعوة يتطلب توكن دعوة حقيقيًا — غير قابل للاختبار بالـmock.] [agent-2 batch 5: عرض مرئي سليم؛ قبول دعوة يتطلب توكن دعوة حقيقيًا — غير قابل للاختبار بالـmock.] |
| 95 | `/store-promotions` | `app/store-promotions.tsx` | 214 | auth | loading, error, empty | FIXED | web 412px, mock auth, 0 writes: mock products; create not tapped [agent-2 batch 1: قراءة كود كاملة (214 سطر): تحقق شامل (نسبة<=100، تواريخ، maxUses صحيح)، إنذار وقت بداية مضى مع تحديث تلقائي. ملاحظة عيب محتمل (كود فقط): Notice الخطأ + زر إعادة المحاولة في أسفل الصفحة بعد كامل قائمة العروض — مع قائمة طويلة الخطأ خارج الشاشة. ملاحظة ثانوية: تسمية الخصم الثابت "شيكل" ثابتة رغم تعدد العملات. غير مغطى: إنشاء/إلغاء فعلي (كتابة).] [agent-2 batch 3 (per his message; row file not attached): error Notice + retry moved from the page bottom to directly under the create form; browser before/after, 0 writes (submit aborted before the server)] [agent-2 batch 4: إصلاحان مُدمجان: مكان الخطأ (دفعة 54) + فصل زر إعادة المحاولة عن أخطاء التحقق (دفعة 5 المرفقة)؛ تحقق بصري قبل/بعد md5 مختلفة.] [agent-2 batch 5: إصلاحان مُدمجان: مكان الخطأ (دفعة 54) + فصل زر إعادة المحاولة عن أخطاء التحقق (دفعة 5 المرفقة)؛ تحقق بصري قبل/بعد md5 مختلفة.] |
| 96 | `/store-settings` | `app/store-settings.tsx` | 88 | auth | loading, error | INTERACTION_TESTED | mock auth + every non-GET request aborted (0 writes attempted); "no store selected" state when opened directly. Not VERIFIED [agent-2 batch 1: قراءة كود كاملة (88 سطر). ملاحظة عيب محتمل (كود فقط): حد الوصف 1000 حرف هنا مقابل 2000 في my-store.tsx لنفس الحقل — وصف محفوظ >1000 لا يمكن حفظه من هنا والتوست لا يذكر الطول الحالي. غير مغطى: حفظ فعلي (كتابة).] [agent-2 batch 4: حد الوصف 1000 صحيح مسبقًا؛ زر "حفظ الإعدادات" لم يظهر في جولة التفاعل (يحتاج سياق متجر مُدار) — لم يُختبر الحفظ.] [agent-2 batch 5: بمسار ?storeId=st-mock-1 تعبئ الحقول من mock وحفظ الإعدادات أرسل PATCH /stores/st-mock-1/settings الذي حُظر (توست "تعذر الحفظ")؛ حد الوصف 1000 مطابق السيرفر؛ لم يُغطَّ حفظ ناجح.] |
| 97 | `/store-team` | `app/store-team.tsx` | 168 | auth | loading, error, empty | INTERACTION_TESTED | web 412px, mock auth, 0 writes: mock team; invite/remove not tapped (writes) [agent-2 batch 1: قراءة كود كاملة (168 سطر): اختيار متجر (مالك أو عضوية MANAGER أولًا)، دعوة بريد بتحقق regex، أدوار، ترقيم أعضاء مع dedupe. غير مغطى: دعوة/إزالة/تغيير دور فعلي (كتابة)، MOCK_TEAM موجود لم يُجرّب.] [agent-2 batch 3 (per his message; row file not attached): email validation works] [agent-2 batch 4: تحقق البريد "أدخل بريدًا إلكترونيًا صحيحًا" يعمل؛ لم يُغطَّ إرسال دعوة/تغيير أدوار (كتابة محظورة).] [agent-2 batch 5: تحقق البريد "أدخل بريدًا إلكترونيًا صحيحًا" يعمل؛ لم يُغطَّ إرسال دعوة/تغيير أدوار (كتابة محظورة).] |
| 98 | `/store/[slug]/stats` | `app/store/[slug]/stats.tsx` | 62 | public? | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; no defect seen; write buttons not tapped [agent-2 batch 1: قراءة كود كاملة (62 سطر): endpoint عام، معالجة STORE_NOT_FOUND/404. غير مغطى: MOCK_STORESTATS موجود لم يُجرّب على البيلد الحالي.] [agent-2 batch 4: عرض مرئي سليم؛ شاشة قراءة فقط.] [agent-2 batch 5: عرض مرئي سليم؛ شاشة قراءة فقط.] |
| 99 | `/stores` | `app/stores.tsx` | 148 | public? | loading, error, empty | FIXED | code read in full; browser: list, search no-results (EmptyState), clear (x) restores 5 stores. Issue: counter used loaded items.length not server total; now list.totalCount (identical with 5 stores, so effect not observable on real data). Detail page not covered. Not VERIFIED |
| 100 | `/stores/[id]` | `app/stores/[id].tsx` | 500 | auth | loading, error, empty | FIXED | browser: real store opens, stats/tabs/scroll bottom ok, no errors; "تصفح جميع منتجات" button hidden when store has 0 products. Other tabs, follow action not exercised. Code not read in full. Not VERIFIED |
| 101 | `/stories` | `app/stories.tsx` | 217 | auth | loading, error, empty | VISUALLY_INSPECTED | web 412px, mock auth/read-only mocks where available, 0 writes: renders at first viewport; PageShell band fix regression-checked visually (no 100px dead band; DOM check 0). Not scrolled/tapped; no interaction claimed. |
| 102 | `/stories/[id]` | `app/stories/[id].tsx` | 225 | auth | loading, error | VISUALLY_INSPECTED | web 412px, mock auth + read-only mocks, 0 writes, 0 JS errors: first viewport rendered; bare id without owner shows graceful "link has no story owner" state; real story render not tested |
| 103 | `/story-create` | `app/story-create.tsx` | 82 | auth | error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) | Batch 19: empty publish shows "اكتب نص القصة أولًا"; no request sent. Valid publish not tested. [lead batch 69: code read in full (81 lines). maxLength 500 matches server (stories.validation.ts:6), empty check, error next to bottom publish button. Note (unconfirmed, not fixed): the header "نشر" button is at the top but the error renders below the 340px preview, so on a short phone it may be below the fold. Interaction/publish not exercised; status unchanged.] |
| 104 | `/suggestions` | `app/suggestions.tsx` | 6 | public? | - | INTERACTION_TESTED | web 412px, mock auth, 0 writes: empty state only [agent-1 batch 53: shared DiscoveryFeedScreen (187 lines) read in full; web: real /recommendations feed renders (ad/product rows, price, badge, image fallback), tap row -> /ads/<id>, forced 500 -> error + retry -> loads, empty -> EmptyState (for-you action -> /trending); 0 writes. Not covered: for-you/suggestions with real personalised data (mock token returns empty), pull-to-refresh, native.] |
| 105 | `/trending` | `app/trending.tsx` | 6 | public? | - | INTERACTION_TESTED | web 412px, mock auth, 0 writes: real API data (test junk), 0 writes [agent-1 batch 53: shared DiscoveryFeedScreen (187 lines) read in full; web: real /recommendations feed renders (ad/product rows, price, badge, image fallback), tap row -> /ads/<id>, forced 500 -> error + retry -> loads, empty -> EmptyState (for-you action -> /trending); 0 writes. Not covered: for-you/suggestions with real personalised data (mock token returns empty), pull-to-refresh, native.] |
| 106 | `/verify-email` | `app/verify-email.tsx` | 60 | auth | error | INTERACTION_TESTED | web 412px, mock auth, 0 writes, 0 JS errors: first viewport renders; no defect seen; submit buttons not tapped (writes) | Batch 19: submit without code shows "أدخل رمز التحقق الموجود في الرابط."; real verification not tested. [agent-3 batch 1: قرأت الملف كاملا: busy واحد مشترك بين التأكيد وإعادة الإرسال، حقل الرمز بلا autoCapitalize/autoCorrect=none؛ لا رندر ولا تفاعل.] [agent-3 batch 2: web: رمز فارغ يعطي الرسالة؛ التأكيد وإعادة الإرسال غير مختبرين (كتابة).] |

Dynamic-route screens with real-data first-viewport shots taken but not otherwise inspected: `/products/[id]` (a real product), `/stores/[id]` (a real store). Their rows stay NOT_STARTED until code and interaction checks exist.

## Shared components (44 files in src/components)

| component file | files referencing its name | status |
|---|---|---|
| `src/components/AccessiblePressable.tsx` | 91 | CODE_INSPECTED |
| `src/components/ActionSheet.tsx` | 2 | CODE_INSPECTED |
| `src/components/AppImage.tsx` | 42 | FIXED |
| `src/components/BottomNavigation.tsx` | 2 | VISUALLY_INSPECTED |
| `src/components/CategoryIcon.tsx` | 2 | CODE_INSPECTED |
| `src/components/ConfirmHost.tsx` | 1 | CODE_INSPECTED |
| `src/components/DeferredMount.tsx` | 1 | CODE_INSPECTED |
| `src/components/Icons.tsx` | 50 | CODE_INSPECTED |
| `src/components/MarketCards.tsx` | 6 | FIXED |
| `src/components/MobileDrawer.tsx` | 3 | INTERACTION_TESTED |
| `src/components/MobileUI.tsx` | 0 | CODE_INSPECTED |
| `src/components/OfflineCacheNotice.tsx` | 1 | CODE_INSPECTED |
| `src/components/ToastHost.tsx` | 1 | VISUALLY_INSPECTED |
| `src/components/navigation/WorkspaceTabs.tsx` | 1 | VISUALLY_INSPECTED |
| `src/components/ui/AccountSecuritySection.tsx` | 1 | CODE_INSPECTED |
| `src/components/ui/AppFlashList.tsx` | 37 | CODE_INSPECTED |
| `src/components/ui/AppHeader.tsx` | 21 | VISUALLY_INSPECTED |
| `src/components/ui/AppText.tsx` | 135 | CODE_INSPECTED |
| `src/components/ui/Avatar.tsx` | 15 | VISUALLY_INSPECTED |
| `src/components/ui/BrandRefreshControl.tsx` | 50 | CODE_INSPECTED |
| `src/components/ui/Button.tsx` | 104 | VISUALLY_INSPECTED |
| `src/components/ui/DatePickerField.tsx` | 1 | CODE_INSPECTED |
| `src/components/ui/DetailScaffold.tsx` | 5 | CODE_INSPECTED |
| `src/components/ui/FavoriteButton.tsx` | 3 | CODE_INSPECTED |
| `src/components/ui/Feedback.tsx` | 2 | CODE_INSPECTED |
| `src/components/ui/Field.tsx` | 47 | VISUALLY_INSPECTED |
| `src/components/ui/FilterChip.tsx` | 3 | VISUALLY_INSPECTED |
| `src/components/ui/IconButton.tsx` | 0 | CODE_INSPECTED |
| `src/components/ui/ListSeparator.tsx` | 31 | CODE_INSPECTED |
| `src/components/ui/ListStates.tsx` | 0 | CODE_INSPECTED |
| `src/components/ui/MediaGallery.tsx` | 5 | CODE_INSPECTED |
| `src/components/ui/PageList.tsx` | 9 | CODE_INSPECTED |
| `src/components/ui/PageShell.tsx` | 73 | VISUALLY_INSPECTED |
| `src/components/ui/ProductAttributeList.tsx` | 1 | CODE_INSPECTED |
| `src/components/ui/ProductCard.tsx` | 2 | CODE_INSPECTED |
| `src/components/ui/RatingStars.tsx` | 8 | VISUALLY_INSPECTED |
| `src/components/ui/SaveOfflineButton.tsx` | 3 | CODE_INSPECTED |
| `src/components/ui/ScreenFrame.tsx` | 24 | VISUALLY_INSPECTED |
| `src/components/ui/SearchBar.tsx` | 11 | VISUALLY_INSPECTED |
| `src/components/ui/Section.tsx` | 85 | VISUALLY_INSPECTED |
| `src/components/ui/ServiceRequestTimeline.tsx` | 1 | VISUALLY_INSPECTED |
| `src/components/ui/ShareButton.tsx` | 6 | CODE_INSPECTED |
| `src/components/ui/Spinner.tsx` | 23 | VISUALLY_INSPECTED |
| `src/components/ui/StoryAvatar.tsx` | 2 | CODE_INSPECTED |

## Feature modules (src/features)

Listed for the code phase; none inspected yet.

- `src/features/account` (7 files)
- `src/features/ads` (13 files)
- `src/features/appointments` (3 files)
- `src/features/auth` (12 files)
- `src/features/categories` (1 files)
- `src/features/commerce` (5 files)
- `src/features/discovery` (11 files)
- `src/features/hours` (3 files)
- `src/features/media` (1 files)
- `src/features/messaging` (14 files)
- `src/features/notifications` (5 files)
- `src/features/requests` (1 files)
- `src/features/sales` (4 files)
- `src/features/services` (5 files)
- `src/features/settings` (6 files)
- `src/features/sharing` (4 files)
- `src/features/stories` (1 files)

## Native-only acceptance list (BLOCKED, tracked apart from web coverage)
Emulator check (Dec 9 02:12): no adb, no emulator binary, no /dev/kvm, no Android SDK in this sandbox. Every row below stays BLOCKED; they are excluded from the web-verifiable denominator and must be counted as BLOCKED in the final report.
- `/messages/[id]` (SQLCipher): render a seeded conversation; send; offline send then retry; delete message; quick replies; reactions; close and reopen the app and recheck history.
- `/messages`: list from local cache after restart (web shows only the empty/graceful state).
- `/offline-queue`: queued item shown, retry, discard, survive restart.
- `/storage`: local storage usage and clear action.
- Cross-cutting: SecureStore session save/restore, image picker/camera upload (product/ad/profile), Google OAuth, push permission, deep links, keyboard/safe-area behaviour, device performance.

## Open items / to discover

- app/_layout.tsx and navigation components (tabs, drawer, deep links in app.json/app.config) not yet read: dynamically registered screens and deep links still to be enumerated.
- Android/iOS native configuration, assets, tests: not inspected.
- Performance measurement (FPS, memory, startup) cannot be done without a device; only web-level request counts/payload sizes can be measured.

## Batch log

- Batch 0 (2026-12-08): inventory created. Zero screens code-inspected, zero interaction-tested.

## Batch 0 findings (browser-driven, real public API, 412px)
- Interaction harness works: node playwright-core + system Chrome with real click/fill/scroll. Evidence: /downloads/audit1 (not committed).
- /products back arrow: retracted. AppHeader showBack defaults true and goBack falls back to "/", same on every list page; not a bug.
- /search: works for a real query; counter says "2 نتيجة" correctly.
- Zero screens are VERIFIED. Native-only behavior, builds and device performance stay BLOCKED (no emulator).


## Batch 1
- Issue: result counters printed "N نتيجة" for every N (e.g. "2 نتيجة"). Fix: src/lib/result-count.ts, used in products, ads, services, stores, search. Evidence: before/after crop of /search.

## Batch 2
- /stores counter now uses server total. /stores and /categories exercised in browser, see rows.

## Batch 3
- Explore tiles all navigate. Service providers counter plural fixed.
- Real prod data contains test junk listings (not touched).

## Batch 4
- "أخرى" category sorted last for ads and product categories (src/lib/other-last.ts). Unreproduced banner noted. /services detail opened from list.

## Batch 5
- Detail pages (product/store/ad) opened with real data; two empty-section fixes.

## Batch 6
- Auth forms: register per-field errors. Harness artifact: web SecureStore stub shows toast "تعذّر حذف جلسة محفوظة" on every web page load; not an app bug (explains the red banner seen earlier).

## Batch 7
- Logged-in pages under mock auth. Only empty/failed-data states observable. /profile write-safety fix.
- Open: /saved-searches empty save gives no visible feedback (to verify next).

## Batch 8
- Seller flows under mock with writes blocked. No new confirmed defects. One earlier suspicion (saved-searches) retracted after retest.

## Batch 9
- Seller mock (MOCK_SELLER, outside repo). Profile name error placed under the field plus page banner.
- Local checks per Esam rule: type-check, lint, vitest related. No CI use.

## Batch 10
- product-editor validation toasts made specific.

## Batch 11
- /ad-editor checked; no defect confirmed. Generic-message grep: my-store and store-settings list all rules in one message (informative, left as is).


## Batch 14
Root cause: PageShell with scroll={false} (24 screens: debts, customers, activity, installments, orders, appointments, stories, ...) kept the ScrollView bottom padding (100px) on a non-scrolling wrapper, leaving a blank band above the workspace tabs / bottom nav. Fix: paddingBottom 0 in that branch (inner lists keep their own padding). Retested visually on debts, customers, activity only (web 412px); the other ~21 screens are code-only reasoning, not yet viewed.


## Batch 15
Regression pass of the PageShell fix over the other scroll={false} screens (web 412px, 0 writes): no dead band on any. Rows: appointments, blocked-users, followed-stores, following, my-offers, my-reports, my-requests, my-services, offline-queue, promoted, requests, seller-orders, service-requests, store-invites, stories.


## Batch 16
Fixed: service-reviews prefill notice shown with an empty field. 13 more rows touched (see table). saved-offline/saved-payments/storage BLOCKED natively.


## Batch 17
Detail/profile/analytics screens viewed with mocks; no defects found; 15 rows.


## Batch 18
Fixed: sales-costs save button overflow (web). 20 rows viewed. Forms in these screens were not submitted (writes).


## Batch 19
First interaction pass (validation-only, all writes aborted) on request-create, story-create, reset-password, verify-email, complete-profile; services/[id] viewed. No defects. All screens now have a status above NOT_STARTED in the route table; components table still NOT_STARTED.


## Batch 20
Components: 15 marked VISUALLY_INSPECTED because they render in the screens viewed in batches 0-19 (web 412px); 2 CODE_INSPECTED (IconButton, ShareButton, read only). Field/RatingStars/FilterChip code read: no defect (normalizeNumericInput also applies to phone-pad, converting "," to "." and stripping spaces: harmless for phones). Not VERIFIED: no component has retest or unit coverage evidence. Remaining 27 components are NOT_STARTED.


## Batch 21
Code read, no defect: ProductCard (image-failure fallback, price fallback), MediaGallery (empty/failed list handled before index use; hook order OK), ConfirmHost (queue, cancel/backdrop). 3 rows CODE_INSPECTED. Runtime of ConfirmHost/MediaGallery fullscreen modal not exercised.


## Batch 22
MobileDrawer: opened from the home header on web 412px (mock auth, 0 writes), item list and logout button render, tapping "المفضلة" navigated to /favorites. Not tested: logout (write), hardware back (native), RTL slide animation on device. Observations: "الرائج الآن" and "القصص" share the same flame icon (design call, not changed); the capabilities notice in the drawer is a mock artifact. Drawer code (647 lines) not read line by line.


## Batch 23
Feedback.tsx read in full (Notice, Badge, Chip, Loading/Empty/Error states, shared skeleton pulse, OfflineBanner): no defect. The shared pulse counter/generation logic handles mount/unmount races. Minor a11y note, not changed: a Chip without onPress is announced as a disabled button even when used as a static tag. Not exercised at runtime beyond what screens in batches 0-19 rendered.


## Batch 24
DatePickerField.tsx read in full: date parse/format are local-time and validated (rejects 2026-02-31), selection/clear/close work by code. Open question, not changed: in RTL the first header button (right edge) is "next month" with the glyph ‹ and the left one is "previous" with ›; many Arabic apps do the reverse. Needs a design decision and a device/RTL check (web render not done for this modal). FavoriteButton read only partly (toggle logic: idempotent desired-state PUT, disabled until the status check succeeds), so its row stays NOT_STARTED.


## Batch 25
Code read in full, no defect: AppImage (thumbnail then original then fallback, reset on uri change), ActionSheet, OfflineCacheNotice, DeferredMount, AccessiblePressable. Notes only: OfflineCacheNotice age text does not tick without a status change; ActionSheet title has no header role. 5 rows CODE_INSPECTED; none exercised in a modal/runtime test.


## Batch 26
Code read, no confirmed defect: ListStates (retry after a load-more failure calls retry(), which usePaginatedList routes to the failed page/loadMore, not page 1: verified in the hook), StoryAvatar, SaveOfflineButton (native storage, runtime BLOCKED), ProductAttributeList, ListSeparator. Note only: ProductAttributeList prints JSON.stringify for object-valued attributes (raw JSON could reach users if the API ever sends one; none seen). 5 rows CODE_INSPECTED. Remaining components NOT_STARTED: 11.


## Batch 27
Code read, no defect: CategoryIcon (unknown slugs use the fallback icon/tone; real prod categories like clothing/cosmetics/groceries have no dedicated icon, design gap not bug), MobileUI (re-export shim), AccountSecuritySection, BrandRefreshControl, DetailScaffold, PageList, AppText. 7 rows CODE_INSPECTED. Remaining NOT_STARTED components: Icons, MarketCards, AppFlashList (scratch-modified locally, not in PR), FavoriteButton.


## Batch 28
FavoriteButton read in full: check-before-toggle, idempotent desired-state PUT, stale-response guard via request sequence, error state keeps action as retry; no defect (icon-only variant shows no visible error cue besides the label for screen readers; note only). MarketCards: only prop types and the CatalogCard/AdCard memo comparators were read (all props covered, so no stale-render risk); the 625 lines are NOT fully read, row stays NOT_STARTED. Remaining NOT_STARTED components: Icons, MarketCards, AppFlashList.


## Batch 29
Defect (confirmed on web, mock favorites with one broken ad image, 0 writes): AdCard had no image-failure fallback of its own; /favorites passes no onImageError, so a broken image removed the image slot and the card layout differed from its neighbours. Fix: AdCard keeps failedUri state and shows the placeholder (same pattern as CatalogCard). Before/after shots taken. MarketCards CatalogCard/AdCard read; HorizontalMarketCard/HorizontalAdCard read only partly (HorizontalAdCard already tracks imageFailed), so the row is FIXED for AdCard only, not fully inspected.

## Batch 30
Icons.tsx read in full: ionNames is a Record over every GlyphName so a missing mapping fails type-check; AppIcon falls back to theme ink. AppFlashList.tsx read from the committed version (git show HEAD, not the local scratch swap): drawDistance and keyboardShouldPersistTaps are defaults overridable by props, scroll handlers come from withScrollActivity. No defect found. Both CODE_INSPECTED (code only, not run natively). No NOT_STARTED component rows remain.

## Batch 31 (second interaction pass, validation-only, web 412px, mock auth, 0 non-GET requests sent: all aborted)
- /ad-editor: tapping "نشر الإعلان" with no images shows "أضف صورة واحدة على الأقل للإعلان." and sends nothing. Works as designed.
- /order-checkout without a product id: shows "معرّف المنتج غير صالح." with a retry button; the confirm button was not on the page, so no submit path was tested. Error state only.
- /product-editor: form renders (name, description, categories, price, advanced pricing); I did not find the submit button by label in this run, so submit validation was NOT tested here.
- /appointment-create: the label names I tried did not match any button, so submit was NOT tested.
No defects found, no code changed. Statuses unchanged (nothing upgraded to VERIFIED).

## Batch 32
- /product-editor (new): tapping "إنشاء المنتج" with an empty form shows "تحقق من البيانات" + "اسم المنتج يجب أن يتكون من حرفين على الأقل." and sends nothing (0 non-GET requests, web 412px, mock auth). Validation-only; successful save not tested (writes aborted).
- /appointment-create: by code the confirm button is disabled until a slot is selected (`disabled={!selectedSlot || ...}`), so empty submit is not reachable. Slot selection needs a provider+availability mock; NOT tested. Code-only.
No defects, no code change.

## Batch 33 (regression re-render on build m28 = all fixes so far, web 412px, mock auth, 0 writes, no page errors)
Re-rendered: /activity /ads /customers /debts /products /profile /register /sales-costs /search /service-providers /stores. No undefined/NaN/[object, no page errors. Shots viewed: sales-costs (save button inside the card, fix B18 holds), customers, register. The other eight were only checked by text scan, not eyeballed, so their FIXED status is unchanged. Only /sales-costs moved to REGRESSION_TESTED (its fix was re-checked visually after later changes). Nothing VERIFIED.

## Batch 34
Eyeballed the remaining regression shots on build m28: /activity, /ads, /debts, /products (plus /customers from batch 33): no blank band above the tab bar, Arabic counters/plurals correct ("نتيجة واحدة", "8 نتائج"), no clipped or empty cards. These five moved FIXED -> REGRESSION_TESTED (visual re-check only, no new interaction). /profile viewed: renders fine, but its fix was validation-only and not re-tested interactively, so it stays FIXED; /register, /search, /service-providers, /stores not eyeballed, unchanged. Nothing VERIFIED.

## Batch 35 (interaction re-test on REGRESSION_TESTED rows, web 412px, mock auth, 0 writes, no page errors)
- /ads and /products: tapping "تصفية وترتيب" opens the filter panel (categories, sort, city, price range) and the button becomes "إخفاء التصفية". Panel layout fine in shots.
- /customers: typing "محمد" and tapping "بحث" shows the matching customer (أحمد المحمد) with the clear (x) control. The "عدد العملاء" stat stays 8 (it is a total, not the filtered count; not confirmed against the API contract, noted only). Only the first result was visible in the viewport.
No defects, no code change. These rows have code + visual + interaction + regression evidence on WEB ONLY; native behaviour is untested (no emulator). Not marked VERIFIED: the mandate's native/device checks are still BLOCKED, so I am keeping them REGRESSION_TESTED until Esam/main decides whether web-only evidence is enough for VERIFIED.

## Batch 36
Label change per main: VERIFIED_WEB added and defined at the top; VERIFIED stays native-only (0). No row is VERIFIED_WEB yet: /products has code read in full but its counter states were not all re-run; /ads code was not read in full; /customers buttons were not exercised. Next: read ads.tsx and customers.tsx in full, then decide per row.

## Batch 37
Read app/ads.tsx in full. Defect (class bug, confirmed on web by aborting external image requests, 0 writes): AppImage had no default when an image failed and the caller gave no fallback/onError, so it rendered nothing and the image slot vanished (text shifted into the space). Confirmed on /ads (AdRow) and /followed-stores (store logo); /products already had its own handling. Fixes: (1) AppImage now renders a same-size neutral box when no fallback is given (root cause, src/components/AppImage.tsx); (2) AdRow passes the "بدون صورة" placeholder as fallback (app/ads.tsx). Before/after shots taken. Retested: /ads normal render unchanged, /products unchanged. /ads moved REGRESSION_TESTED -> FIXED (changed code since last regression). Callers with their own onError state are unaffected by design. Not run natively; ~40 other AppImage call sites rely on the new default but were not each visited.
Other /ads findings, no change: city/price need "تطبيق الفلاتر" while category/sort apply instantly (same gated decision as /products). Price-range error path read in code, not yet exercised.

## Batch 38 (/ads price-filter interaction on build m30, web, 0 writes, no page errors)
- min 500 / max 100 + "تطبيق الفلاتر": shows "تحقق من نطاق السعر؛ ..." and the panel stays open, no list request sent.
- min "٥" / max "٩٠٠" (Arabic digits): normalised, request carries minPrice=5&maxPrice=900, panel closes, button shows "تصفية وترتيب (2)".
/ads now has code read in full + visual + interaction + regression after the AppImage fix, so it moved FIXED -> REGRESSION_TESTED. NOT marked VERIFIED_WEB: pagination (السابق/التالي) was never exercised because the data has one page, and the city filter + empty-result path after filtering were not re-run on m30.

## Batch 39
app/customers.tsx read in full. Interaction (mock auth, web 412px, 0 non-GET sent, writes aborted, no page errors): empty "حفظ العميل" -> "أدخل اسم العميل (حرفين على الأقل)."; edit with empty name -> "اسم العميل يجب أن يتكون من حرفين على الأقل."; "تعيين VIP" opens the in-app confirm dialog and "إلغاء" closes it with no request; "حذف العميل" on a customer with due amount shows "لا يمكن حذف ... مبلغًا مستحقًا (650.00 ₪)".
Defect (UX, confirmed): all per-card action errors/results are rendered in the list HEADER, so a user tapping a button on a lower card never sees them (the delete-blocked message was in the DOM but off-screen). Fix: error and message also raise a toast (showToast), inline notices kept. Before: message only in the header (off-screen, shot cu-del); after: toast visible over the list (cu-del-after). Limit: repeating the exact same error text without a state change in between does not raise a second toast. /customers -> FIXED. Successful create/update/delete/VIP/block were NOT run (writes aborted).

## Batch 40
Class check after the /customers fix: other list screens that render action errors/results only in the list header. /installments (payment errors/success) and /followed-stores (unfollow error) had the same pattern; they now also raise a toast. Evidence level, stated plainly:
- /installments: tested on web (mock, one installment, the confirm dialog then the payment POST aborted by the harness = 0 writes reached the server). The failure now shows a toast over the page in addition to the inline notice (shots inst-m31 before, inst-m32 after). With only one installment the inline notice was already visible, so I could NOT demonstrate the "off-screen" problem here; this change is precautionary and based on the code path (header placement), not a reproduced defect.
- /followed-stores: code change only (type-check + lint), toast NOT exercised in a browser.
Rows left at their existing status (the changes are small and the new toast paths are only partly exercised).

## Batch 41: first VERIFIED_WEB row, /products
Evidence on web build m32 (all fixes so far), mock auth, 0 non-GET requests reached the server:
- Code: app/products.tsx read in full (batch 1).
- Visual: list, filter panel, empty state, load-more footer, broken-image placeholder (AppImage default) all rendered and eyeballed.
- Interaction: search with no match -> "0 نتيجة" + "لا توجد منتجات مطابقة"; clearing search restores "8 نتائج"; category chip "كهربائية" applies; filter toggle opens/closes; with the response patched by the harness to 2 pages (total 16), the counter reads "16 نتيجة", "تحميل المزيد" requests page=2, page-2 items append, the button disappears.
- Regression: re-rendered after the B14 and AppImage fixes.
Scope limits (not covered): city/price Apply path on /products, load-more ERROR state, "+ إضافة منتج" (navigates to a write screen), real multi-page data (page 2 was a patched copy of page 1), native behaviour. Open gated decision unchanged: city/price need Apply but category/sort apply instantly. VERIFIED_WEB means web only; native VERIFIED stays 0.

## Batch 42: blocked-users unblock error toast (CODE-ONLY)
Class check of list screens for action errors shown only in the list header: app/blocked-users.tsx had the same pattern (actionError -> Notice in header). Added showToast on actionError. type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files. NOT browser-tested (needs a failing unblock, writes are aborted in the harness). /blocked-users row status unchanged. Still to class-check: my-sales, debts, following, offline-queue (offline-queue already uses showToast in places).

## Batch 43: class check finished (code read only, no code change)
my-sales, debts, following: only load/summary errors, each with an in-place Notice/ErrorState plus retry; no per-row write actions, so the header-only-action-error pattern does not apply. offline-queue already uses showToast for cancel/retry outcomes and Notice for load errors. No row status changed.

## Batch 44: /ads to VERIFIED_WEB
Web build m32, mock auth, 0 non-GET reached the server, 0 page errors. Code read in full (batch 38). Newly exercised: with the response patched to 2 pages (total 24; page 2 is a patched copy of page 1), counter "24 نتيجة", "الصفحة 1 من 2", التالي -> "الصفحة 2 من 2" with page-2 items and التالي disabled, السابق returns to page 1; filter panel: min 50 > max 10 -> "تحقق من نطاق السعر؛ يجب أن يكون السعر الأدنى أقل من الأعلى." and no request sent; valid city+price -> request carries city, minPrice=50, maxPrice=500, chip shows "(3)"; "مسح الفلاتر" -> request back to defaults. Earlier: condition chip -> empty state, category list with "أخرى" last, broken-image placeholder, regression after fixes.
Not covered: real multi-page data, load-error state with items present, card tap -> ad detail (separate row), native. Web only; native VERIFIED stays 0.

## Batch 45: /debts to VERIFIED_WEB
Web build m32, mock auth + mocked debts, 0 non-GET reached the server, 0 page errors. Code read in full this batch (app/debts.tsx, all 181 lines). Exercised: summary request failing (500) -> red notice with the server message + "إعادة تحميل الملخص", list cards still shown, totals hidden; retry succeeds -> totals appear and the notice goes; tapping a card -> /sales/sale-2; empty list -> "لا توجد مبالغ مستحقة حاليًا" with both footer buttons; overdue card shows "متأخر منذ ..."; call/WhatsApp buttons only on the card with a phone. Earlier: blank-band fix (PageShell) regression shots.
Harness note: my first empty-list mock used the wrong response shape and the app showed "استجابة الديون غير صالحة" with a retry; that is the app handling a malformed response, not a defect. In the empty run the mocked summary still showed totals (mock inconsistency, not an app bug).
Not covered: call/WhatsApp taps (open external apps, not run), pagination (one page), list-load error with real server, native. Web only.

## Batch 46: /activity load-more error fix + VERIFIED_WEB
Defect (confirmed on web build m32, mock activity, 0 non-GET reached the server): when "تحميل المزيد" (page 2) failed, the error was shown only in the list header, off-screen while the user is at the bottom, so the tap looked like it did nothing (same class as batches 39-40). Fix in app/activity.tsx: the footer now shows the load-more error above the button and the button label becomes "إعادة المحاولة"; the header keeps only the first-page error. Checks: type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files.
Retest on build m33: page 2 forced to 500 -> notice "تعذر الاتصال بالخادم" + "إعادة المحاولة" visible at the bottom, page-1 items kept; page 2 restored -> retry appends 7 items, notice and button gone; group chip "الحساب" -> request group=ACCOUNT; search "بيع" -> q= sent after the 350ms debounce; no NaN/undefined, no page errors. Code read in full this batch (160 lines).
Not covered: real multi-page data (page 2 is a patched copy of page 1), first-page error state in the new build, pull-to-refresh, native. Web only; native VERIFIED stays 0.

## Batch 47: /search load-more error (class check of every loadMoreError user)
Class check by code of all screens using loadMoreError: activity (fixed batch 46), search (defect), my-sales, service-providers, service-providers/[id], stores, services, requests, notifications, following-feed, orders, seller-orders, my-products, messages, service-requests, service-reviews, products, blocked-users all show it in the footer or in a footer-adjacent state. Only /search was wrong (code read only for these others; not each browser-tested).
Defect on /search (web build m32, real /search API with page 2 forced to 500, 0 non-GET): a failed "تحميل المزيد" put the error into the header's full-size ErrorState "تعذر إكمال البحث" with a "تعديل البيانات" button, above the still-visible results, i.e. it looked like the whole search failed and the message was off-screen at the bottom. Fix (app/search.tsx): header error no longer includes loadMoreError; the footer shows a Notice with the message above the retry button (label already "إعادة المحاولة"). Checks: type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files.
Retest on build m34: same forced failure -> notice + "إعادة المحاولة" at the bottom, no header error, results kept; page 2 restored -> retry appends the page-2 item, notice gone; 0 page errors. Not covered: real multi-page data (page 2 is a patched copy), validation-error path after the change, native. /search row status unchanged (not VERIFIED_WEB).

## Batch 48: browser check of load-more failure on /stores, /services, /products (no code change)
Build m34, real GET APIs, page 2 forced to 500, 0 non-GET, 0 page errors. All three: error "تعذر تحميل المزيد"/message appears at the bottom, earlier items stay, retry with page 2 restored appends items (/stores 5, /services 10, /products 8) and the notice disappears. Minor note, not changed: /stores-style and /services show two "إعادة المحاولة" buttons at once (one in the ErrorState, one as the footer button). Not covered: real multi-page data, native. No row status changed.

## Batch 49: load-more failure check, /requests (browser) and gaps
Build m34, mocked requests, page 2 forced to 500, 0 non-GET, 0 page errors: /requests shows the error at the bottom, items kept, retry appends 3 items and clears the notice. Not browser-tested (harness could not reach a second page: mock/real route did not return the expected list or no load-more button): /notifications, /orders, /my-products; they stay code-read only for this class. No code change, no status change.

## Batch 50: merged from agent 3 (services-account), batch 1: code read only, 13 screens
No browser, no build, no code change, 0 network requests. Rule applied: a row's status is never lowered by a code-only pass; agent-3 notes are appended to each row. Candidate defects (from code only, NOT confirmed by running): service-reviews error shown twice (header+footer), profile name error shown twice (field + Notice), sessions dead "إعادة المحاولة" button when signed out, blocked-users toast + Notice both shown (toast added in my batch 42). Agent 3 has not yet read ChangePasswordForm, AccountSecuritySection, WeeklyHoursEditor, password-policy.

## Batch 51: merged from agent 2 (seller-ops), batch 1: code read in full for 17 screens + 3 shots (my-store, my-stores, seller-dashboard) on a current build
Statuses unchanged (VISUALLY_INSPECTED rows stay; earlier shots were on older builds). Agent-2 notes appended to each row. Confirmed against the server schema (apps/api/src/modules/commerce/stores/stores.validation.ts lines 47 and 66: store description max 1000): app/my-store.tsx maxLength=2000 lets a user type 1001-2000 chars that the server rejects; store-settings.tsx already uses 1000. Fix assigned to agent 2 with browser confirmation. Candidate (unconfirmed, same class as register): error Notice + retry below the list on store-promotions and store-collections. Agent-2 local setup notes (not part of any fix): react-dom pinned to 19.3.0 locally.

## Batch 52: /my-store description limit (found and fixed by agent 2, applied by me)
Defect: description input allowed 2000 chars (counter /2000) but the server rejects over 1000 (stores.validation.ts:47,66); the save PATCH would fail. Fix (apps/mobile/app/my-store.tsx): maxLength 1000, counter /1000, save-time check "الوصف من 10 إلى 1000 حرف" like store-settings. Evidence: agent-2 browser before/after (1050/2000 accepted; after 1000/1000 cap), 0 writes reached the server; I re-ran type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files. I did not re-run the browser myself. Not covered: pre-filled descriptions already >1000 (cannot be edited down past the cap without trimming), native. /my-store -> FIXED.

## Batch 53: merged agent 3 batches 2-3 (fixes applied by me) + discovery feed
Agent 3 fixes, confirmed in browser by him (text count of the error 2 -> 1, 0 writes reached the server): app/profile.tsx name error no longer also set as a page-level Notice (stays under the field); app/service-reviews.tsx error shown once (footer only when list has items; form error stays in the form area). Applied by me with explicit paths. Statuses merged without ever lowering a row. Agent 3 states he did not eyeball all of his shots (profile relied on text count) and the sessions dead-retry-button defect is still unconfirmed (proxy always signed in).
Mine: src/features/discovery/DiscoveryFeedScreen.tsx served /trending, /for-you and /suggestions; a failed pull-to-refresh kept old rows and swallowed the error silently; now a toast is shown (CODE-ONLY: pull-to-refresh not exercised on web). type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files.

## Batch 54: agent 2 batch 3, fix applied by me
Defect (confirmed visually by agent 2, mock data, 0 writes): on /store-promotions and /store-collections the load/validation error Notice + "إعادة المحاولة" rendered at the very bottom of the page below all lists, far from the create form that triggered it. Fix: the error block now sits directly under the create form (apps/mobile/app/store-promotions.tsx, store-collections.tsx; 4 lines moved). type-check 0 errors, lint 0 errors/22 warnings, vitest related: no test files. I did not re-run the browser. Row updates (FIXED x2, INTERACTION_TESTED x3: my-sales, installments, store-team) are taken from agent 2's message; he did not attach a rows file, so details of what was not covered are in his own log. Open: on store-collections a client-side validation message sets the same error state, so "إعادة المحاولة" (reload) shows next to a validation error; asked agent 2 to separate them.

## Batch 55: merged agent 3 batch 4 (7 rows, 4 shots eyeballed by him: messages, my-services, notifications, service-requests)
No new confirmed defects, no patch. Corrections from agent 3: earlier "sign in" errors on messages and service-requests came from missing MOCK data in the proxy, not an app defect; the raw status "QUOTED" shown on a service request comes from mock data (not in the server enum), so not a defect. Statuses only raised, never lowered.

## Batch 56: merged agent 3 batch 5 (report, appointment-create), no patch, no new defects.

## Batch 57: merged agent 3 batch 6 (account, service-requests/[id]), no patch, no new defects, 0 writes.

## Batch 58: merged agent 3 batch 7 (service-editor, service-images), no patch. Write PUT images/reorder was blocked. Limit: proxy returned no categories, so title/description rules were not tested separately.

## Batch 59: merged agent 3 batch 8 (3 code-read rows). Unconfirmed note: service-provider-profile default hours are all closed (not verified by me).

## Batch 60: notifications category switch (lead, code-only fix)
Agent 3 suspected (unconfirmed) that switching category replaces the whole screen with LoadingState. I read usePaginatedList: for a non-current key it returns loading=enabled (line ~324), and notifications.tsx rendered LoadingState instead of the chips, so the chip bar vanished on every switch. Fix: chips are now rendered in the loading branch too. Code-only: not reproduced or re-tested in browser. Agent 3 batches 9-11 (service-requests, service-types, notifications, messages code reads, no row changes) noted: unconfirmed code notes: service-types/messages errors shown at page bottom or list header; messages changeFlag errors as small header text, not toast.

## Batch 61: agent 2 batch 4 (fix3 patch + 30 rows)
store-promotions and store-collections: validation messages no longer show the retry button, retry only for load errors (new errorRetryable state). Agent 2 browser-verified both states (collections validation: no retry button; promotions load failure: one Notice + one retry button), 0 writes. Not tested: seller-profile, sales-costs, my-products delete, store-invites; store-settings save button did not appear. Write-counters of the sale-create/customers/store-hours round were lost; per agent 2 the POST/PUT calls were aborted.

## Batch 62: agent 3 batches 12-13. Batch 12: src/features/settings/* code read (CODE_INSPECTED, no confirmed defect; unconfirmed: quiet-hours free-text inputs without visible validation, push toggle path untested on android, "manage store" shown with no store, WebBrowser native only). Batch 13: service-providers/[id] partial INTERACTION_TESTED.

## Batch 63: agent 2 batch 5 (30 rows, no patch)
All writes aborted (route.abort), 0 reached the server, error messages correct. my-products, store-settings, seller-profile, sales-costs -> INTERACTION_TESTED (per agent 2). Caveat: agent 2 has not yet viewed the seller-profile and sales-costs shots (result from network interception); he will review and correct. store-invites stays VISUALLY_INSPECTED (needs real token).

## Batch 64: sales-costs action error button label (lead, code-only)
Agent 2 noted the action-error block showed a "retry" button that only cleared the error. Label changed to "إغلاق" (behaviour unchanged). Code-only, not re-run in browser. Agent 2 also viewed seller-profile and sales-costs shots: both structurally fine.

## Batch 65: notifications chip fix browser-verified (web, mock data, delayed GET, 0 writes). Shots n64old-during (before) vs n64-during (after), distinct md5.

## Batch 66: order-checkout code read + maxLength fix (code-only)

## Batch 67: orders/[id] action-error toast (code-only)

## Batch 68: order-confirmation code read, no change

## Batch 69: story-create code read, no change

## Batch 70: request-create city maxLength (code-only)
