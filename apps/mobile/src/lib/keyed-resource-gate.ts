/**
 * بوابة مفتاح المورد: تمنع عرض بيانات حُمّلت تحت مفتاح مختلف (حساب آخر،
 * كيان آخر، أو فلتر آخر) أثناء تحميل المفتاح الجديد.
 *
 * useAsyncResource يحتفظ بالبيانات في state بين تغيّرات المفتاح؛ بدون هذه
 * البوابة تظهر مبيعات/طلبات/محفوظات الحساب السابق للحساب الجديد لحظة
 * التبديل حتى يكتمل الجلب الجديد. usePaginatedList يفرغ العناصر عند تغيّر
 * المفتاح لهذا السبب نفسه («Do not show data from the previous user»).
 */
export type KeyedResourceGate = {
  /** يعلّم أن القيمة الحالية تخص هذا المفتاح (بعد نجاح جلب/كاش/تعديل محلي). */
  markFor: (key: string) => void;
  /** يمسح الملكية (مثلًا عند إسقاط البيانات نهائيًا). */
  clear: () => void;
  /** يعيد القيمة إن كانت تخص المفتاح الحالي، وإلا null. */
  visible: <V>(value: V | null, currentKey: string) => V | null;
  /** المفتاح المالك الحالي (للاختبار والتشخيص). */
  ownerKey: () => string | null;
};

export function createKeyedResourceGate(initialKey?: string | null): KeyedResourceGate {
  let owner: string | null = initialKey ?? null;
  return {
    markFor(key: string) {
      owner = key;
    },
    clear() {
      owner = null;
    },
    visible<V>(value: V | null, currentKey: string): V | null {
      if (value == null) return null;
      return owner !== null && owner === currentKey ? value : null;
    },
    ownerKey() {
      return owner;
    },
  };
}
