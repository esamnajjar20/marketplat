/**
 * RESILIENCE-ERR-SURFACE-01
 *
 * Resolves the backend's own `message` string for user-facing display.
 *
 * The site is Arabic-only, so a raw English backend message must never be
 * rendered as-is. Resolution order:
 *   1. The message already contains Arabic → it is a user-facing sentence
 *      authored bilingually on the backend; pass it through (errorParser
 *      has already sanitised/truncated it).
 *   2. An exact match in the translation table below → the Arabic entry.
 *   3. Otherwise undefined → the caller falls back to its generic Arabic
 *      status message.
 *
 * The table is deliberately small and covers service-authored English
 * business-rule messages that carry real meaning the generic
 * «البيانات المرسلة غير صحيحة» hides (audit: "You cannot report your own
 * ad" surfaced as a generic validation error). Extend it when a backend
 * throws a new user-facing English message without a machine-readable
 * `code` — though the preferred fix is always a `code` the dictionary in
 * lib/i18n/ar/errors.ts can translate generically.
 */

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;

const SERVER_MESSAGE_TRANSLATIONS: Record<string, string> = {
  // trust/reports/reports.service.ts — self-report and duplicate-report
  // guards (one per ReportTargetType label).
  'You cannot report your own ad': 'لا يمكنك الإبلاغ عن إعلانك الخاص',
  'You cannot report your own user': 'لا يمكنك الإبلاغ عن حسابك الخاص',
  'You cannot report your own store': 'لا يمكنك الإبلاغ عن متجرك الخاص',
  'You cannot report your own product': 'لا يمكنك الإبلاغ عن منتجك الخاص',
  'You cannot report your own service listing': 'لا يمكنك الإبلاغ عن خدمتك الخاصة',
  'You have already reported this ad': 'لقد أبلغت عن هذا الإعلان مسبقًا',
  'You have already reported this user': 'لقد أبلغت عن هذا الحساب مسبقًا',
  'You have already reported this store': 'لقد أبلغت عن هذا المتجر مسبقًا',
  'You have already reported this product': 'لقد أبلغت عن هذا المنتج مسبقًا',
  'You have already reported this service listing': 'لقد أبلغت عن هذه الخدمة مسبقًا',
};

/**
 * @param backendMsg the sanitised backend `message` (errorParser already
 * stripped HTML and capped the length), or undefined when the response had
 * no usable message.
 * @returns an Arabic message safe to show, or undefined to fall back.
 */
export function resolveServerMessage(backendMsg: string | undefined): string | undefined {
  if (!backendMsg) return undefined;
  if (ARABIC_CHAR_RE.test(backendMsg)) return backendMsg;
  const key = backendMsg.trim();
  return Object.hasOwn(SERVER_MESSAGE_TRANSLATIONS, key) ? SERVER_MESSAGE_TRANSLATIONS[key] : undefined;
}
