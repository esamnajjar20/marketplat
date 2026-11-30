# تكامل Webhooks الصادرة في MarketPlat

هذه النسخة تدعم إرسال نسخة محدودة من أحداث MarketPlat إلى **عنوان HTTPS واحد يحدده مشغّل النظام**. التكامل اختياري، ويظل معطلاً ما لم تُضبط متغيرات البيئة التالية في خدمة Go Worker:

```env
GO_WORKER_WEBHOOK_URL=https://integrator.example.com/marketplat/events
GO_WORKER_WEBHOOK_SECRET=<secret-random-at-least-32-characters>
```

اترك المتغيرين فارغين لتعطيل الإرسال. يجب ضبطهما معًا. لا تضع بيانات اعتماد داخل عنوان URL؛ عناوين URL التي تحتوي query string أو userinfo أو fragment مرفوضة. يسمح بـ HTTP فقط إلى `localhost` أو عنوان loopback في التطوير المحلي.

## الأحداث المسموح بها

يتم إرسال الأحداث المكتملة فقط من Outbox، ومن القائمة المحددة في الكود:

- `FOLLOWED_ACTIVITY_NOTIFICATION`
- `SAVED_SEARCH_MATCH_NOTIFICATION`
- `MARKETPLACE_ORDER_NOTIFICATION`

لا ينسخ العامل `payload` الأصلي من Outbox. شكل الرسالة محدود إلى:

```json
{
  "id": "outbox-event-id",
  "version": 1,
  "type": "MARKETPLACE_ORDER_NOTIFICATION",
  "aggregate": { "type": "MARKETPLACE_ORDER", "id": "aggregate-id" },
  "occurredAt": "2026-11-30T10:00:00Z"
}
```

لا يتضمن هذا العقد اسم المستخدم أو بريده أو هاتفه أو نص الرسالة أو تفاصيل الدفع. إذا احتاج التكامل بيانات أخرى، فيجب تصميم حقل/حدث صريح ومراجعته من ناحية الخصوصية قبل إضافته؛ لا تمرر Outbox payload بالكامل.

## التوقيع والتحقق

يرسل العامل الترويسات التالية:

- `X-MarketPlat-Event`: نوع الحدث.
- `X-MarketPlat-Delivery`: معرّف صف التسليم.
- `X-MarketPlat-Timestamp`: وقت التوقيع بصيغة Unix seconds.
- `X-MarketPlat-Signature`: التوقيع `sha256=<hex>`.
- `Idempotency-Key`: معرّف Outbox event.

التوقيع هو HMAC-SHA256 على النص التالي، باستخدام السر المشترك:

```text
<timestamp>.<raw-request-body>
```

على المستقبِل التحقق من التوقيع على **البايتات الأصلية للطلب قبل JSON parsing**، ومقارنة التوقيع باستخدام مقارنة ثابتة الزمن، ورفض timestamp الأقدم/الأحدث من نافذة قصيرة (يوصى بـ 5 دقائق). بعد التحقق، يجب التعامل مع `id` أو `Idempotency-Key` كمفتاح فريد مخزن دائمًا لمنع تنفيذ الحدث مرتين.

مثال Node.js مبسط للتحقق (يجب قراءة raw body قبل middleware الخاص بـ JSON):

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifyMarketPlatWebhook(rawBody: Buffer, headers: HeadersLike, secret: string): boolean {
  const timestamp = headers['x-marketplat-timestamp'];
  const signature = headers['x-marketplat-signature'];
  if (!timestamp || !/^\d+$/.test(timestamp) || !signature?.startsWith('sha256=')) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  const expected = createHmac('sha256', secret)
    .update(timestamp + '.', 'utf8')
    .update(rawBody)
    .digest();
  let supplied: Buffer;
  try {
    supplied = Buffer.from(signature.slice('sha256='.length), 'hex');
  } catch {
    return false;
  }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

type HeadersLike = Record<string, string | undefined>;
```

هذا المثال يوضح التحقق فقط؛ يجب أن يستخدم المستقبِل تخزينًا دائمًا لمفاتيح idempotency، وألا يرد `2xx` قبل تثبيت الحدث/المهمة لديه.

## التسليم وإعادة المحاولة

- التسليم **at-least-once**، وليس exactly-once. قد يصل الحدث مرة أخرى إذا نجح المستقبِل لكن انقطع الاتصال قبل وصول الرد إلى Go.
- أي رد `2xx` يعد نجاحًا.
- `408` و`429` و`5xx` وأخطاء الشبكة قابلة لإعادة المحاولة.
- أخطاء `3xx` ومعظم `4xx` تنتقل إلى `DEAD` للمراجعة بدل تكرار طلب غير صالح بلا نهاية.
- عدد المحاولات الأقصى 12، مع Backoff يبدأ من 30 ثانية ويزداد حتى 6 ساعات.
- مدة Lease دقيقتان، ووقت طلب HTTP الأقصى 10 ثوانٍ.
- يحتفظ بسجلات التسليم الناجح 30 يومًا؛ سجلات `DEAD` تبقى للمراجعة ولا تُحذف بواسطة تنظيف النجاح.
- يحتفظ العامل بالأحداث المكتملة من آخر 30 يومًا فقط عند تفعيل التكامل، لتفادي تسليم تاريخ قديم بلا حدود.

## المراقبة والتشغيل

بعد تطبيق Prisma migration التالية:

```text
20261130150000_add_webhook_delivery_queue
```

فعّل المتغيرين في Go Worker وأعد تشغيله. لا يلزم إيقاف Express Outbox؛ Webhook Worker يقرأ الأحداث بعد اكتمالها في Outbox بشكل مستقل.

نقطة الحالة المحمية برمز `GO_WORKER_TOKEN`:

```text
GET /internal/webhooks/delivery/status
```

كما تظهر المقاييس التالية في `/metrics` (المسار محمي بالرمز نفسه):

- `marketplat_webhook_delivery_pending`
- `marketplat_webhook_delivery_processing`
- `marketplat_webhook_delivery_dead`
- `marketplat_webhook_delivery_oldest_pending_seconds`

تتضمن قواعد التنبيه: أكثر من 500 عملية معلقة لمدة 10 دقائق، وعمر أقدم عملية يتجاوز 5 دقائق، وأي صف في `DEAD`. وتتضمن لوحة Grafana أربعة مؤشرات للحالات الأربع (Pending وProcessing وDead والعمر).

راقب ارتفاع `pending` أو `oldest_pending_seconds` أو ظهور `dead`. لا تضع سر التوقيع في السجلات أو في واجهة المستخدم، ودوّره بالتنسيق بين المرسل والمستقبِل.
