/**
 * Stable sonner ids for toasts that can be fired by BOTH a mutation hook and the
 * component that triggered it. Sonner updates a toast in place when the same id
 * is used again, so the user sees one toast (the later, richer one) instead of two.
 */
export const TOAST_IDS = {
  serviceRequestCreated: 'service-request-created',
} as const;
