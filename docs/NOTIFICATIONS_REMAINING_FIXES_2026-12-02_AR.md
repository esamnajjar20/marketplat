# استكمال تدقيق الإشعارات — 2 ديسمبر 2026

## ما تم تنفيذه

### 1) ترقيم صفحات حقيقي في مركز الإشعارات
- استبدال زيادة `limit` وإعادة طلب القائمة من الصفحة الأولى بـ `useInfiniteQuery`.
- أول طلب يجلب 20 إشعارًا، وكل ضغطة «تحميل المزيد» تجلب `pageParam` التالي فقط.
- يعتمد إيقاف التحميل على `meta.hasNextPage` القادمة من الخادم.
- أضيفت إزالة تكرار بالـ ID عند دمج الصفحات لتفادي تكرار السجلات عند تغير القائمة أثناء التصفح.
- يستمر حفظ أول صفحة في لقطة Offline، لكن لا تُستخدم اللقطة المحلية لتغذية استعلام متصل؛ حتى لا تبدو اللقطة المحدودة وكأنها كامل السجل.
- لم يتغير عقد API أو شكل الاستجابة، ولم تُضف ترحيلات قاعدة بيانات.

### 2) Virtualization فعلية للقوائم الطويلة
- إضافة `VirtualNotificationList` دون اعتماد مكتبة جديدة.
- عند تجاوز 40 عنصرًا، تعرض الواجهة النافذة المرئية مع overscan قدره 520px بدل تركيب كل الصفوف في DOM.
- تقاس ارتفاعات الصفوف والعناوين بواسطة `ResizeObserver` وتُستخدم offsets متغيرة؛ لا يفترض التنفيذ أن كل الإشعارات متساوية الارتفاع.
- تبقى القوائم القصيرة مرسومة بالطريقة العادية لتجنب كلفة virtualizer غير اللازمة.
- يبدأ تفعيل virtualization بعد hydration لتجنب اختلاف SSR/Client.
- تتحول القائمة إلى منطقة تمرير داخلية بحد أقصى 72vh عندما تُفعّل virtualization.

### 3) منع سباق تجميع إشعارات الرسائل
- تغليف lookup ثم update/create في معاملة PostgreSQL واحدة.
- أخذ `pg_advisory_xact_lock(hashtextextended(...))` بمفتاح يجمع المستخدم والمحادثة قبل قراءة سجل الإشعار.
- هذا يجعل عمليتي إنشاء رسالة متزامنتين لنفس المستخدم/المحادثة تتسلسلان حتى عبر أكثر من API instance، بينما تبقى المحادثات الأخرى مستقلة.
- تنفيذ نشر SSE وإبطال الكاش بعد نجاح المعاملة فقط؛ فلا يرى العميل إشعارًا لم يثبت بعد.
- لا حاجة إلى migration أو index إضافي؛ تم تجنب إضافة قيد فريد على JSONB مع الحفاظ على بنية الجدول الحالية.
- إضافة اختبار وحدة يتحقق من ترتيب lock قبل lookup ومن زيادة `data.count` بدل إنشاء سجل ثانٍ.

## التحقق المنفذ
- `notifications-final-implementation-audit.mts`: **10/10** فحوص مصدرية ناجحة.
- `render-regression-audit.mts`: ناجح.
- `verify-notification-destinations-audit.mts`: ناجح.
- TypeScript `transpileModule`: لا توجد أخطاء صياغة في الملفات المعدلة.
- `unzip -t` للملف النهائي: لا أخطاء في الأرشيف.

## حدود التحقق
- لم تُشغّل Vitest/Jest أو Next build أو API build؛ لا توجد `node_modules` في النسخة المرفقة، وإصدار Node المتاح 22.16.0 بينما المشروع يطلب `>=22.18 <25`.
- محاولة `tsc --noEmit -p frontend/tsconfig.json` لم تكن صالحة كحكم على التعديلات بسبب غياب React وNext وAxios وبقية تعريفات الاعتماديات؛ ظهرت أخطاء `Cannot find module` وأخطاء مشتقة منها في ملفات كثيرة.
- اختبار القفل هو اختبار وحدة لترتيب العمليات، وليس اختبار تزامن حيًا على PostgreSQL. يلزم تشغيل اختبار تكاملي متزامن على قاعدة اختبار قبل النشر.
- لم يُجر قياس DOM أو FPS على متصفح/جهاز حقيقي؛ virtualization مبنية ومتحقق من وجود مسارها ساكنًا، لكن يلزم profiling حي لتأكيد مقدار التحسن.

## الملفات المعدلة
- `frontend/hooks/queries/useNotifications.ts`
- `frontend/components/notifications/NotificationsPage.tsx`
- `frontend/components/notifications/NotificationRow.tsx`
- `frontend/components/notifications/VirtualNotificationList.tsx` (جديد)
- `frontend/scripts/notifications-final-implementation-audit.mts` (جديد)
- `apps/api/src/modules/engagement/notifications/notifications.repository.ts`
- `apps/api/tests/unit/notifications.repository.test.ts`
