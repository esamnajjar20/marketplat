/**
 * مفتاح مورد فاتورة البيع في useAsyncResource.
 *
 * يجب أن يتضمّن معرّف الحساب لا مجرّد وجود جلسة: المفتاح القديم كان
 * `${id}|${accessToken ? 1 : 0}`، فإذا خرج مستخدم وسجّل آخر الدخول والشاشة ما
 * تزال مركّبة على نفس معرّف البيع بقي المفتاح `id|1` دون تغيير، فلا يتعامل
 * useAsyncResource مع البيانات على أنها لمالك مختلف وتبقى فاتورة الحساب السابق
 * معروضة. إدخال userId في المفتاح يجعل تبديل الحساب يعيد التحميل ويصفّر البيانات.
 */
export function saleReceiptResourceKey(
  saleId: string | undefined,
  userId: string | null | undefined,
): string {
  return `${saleId ?? ''}|${userId ?? ''}`;
}
