/**
 * حارس نتائج التحميل المرتبطة بالحساب الحالي.
 *
 * النمط الذي يعالجه: شاشة تبدأ تحميلًا لحساب معيّن، ثم يتبدّل الحساب (خروج/دخول
 * بحساب آخر) والشاشة ما تزال مركّبة، فتصل نتيجة التحميل القديمة بعد التبديل.
 * دون هذا الحارس تُطبَّق النتيجة القديمة على الحالة وتُعرض بيانات الحساب السابق
 * للحساب الجديد. طبقة التخزين مفصولة بالمالك، لكن الفصل لا يحمي النتائج التي
 * بدأت قبل التبديل؛ الحارس هنا يكمّله في طبقة العرض.
 */

/**
 * نتيجة تحميل بدأت للحساب startedForUserId لا تُطبَّق على الحالة إلا إذا بقي
 * هو الحساب الحالي لحظة وصولها.
 */
export function shouldApplyLoadedSnapshot(
  startedForUserId: string | null,
  currentUserId: string | null | undefined,
): boolean {
  return startedForUserId === (currentUserId ?? null);
}

/**
 * البيانات المحمّلة في الحالة تخص الحساب الحالي فقط إذا سُجّل أنها حُمّلت له.
 * القيمة undefined تعني أن التحميل لم يكتمل قط لهذه الشاشة، فلا تُعرض القوائم.
 */
export function isSnapshotForCurrentUser(
  loadedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  return loadedUserId !== undefined && loadedUserId === (currentUserId ?? null);
}
