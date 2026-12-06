/**
 * Moves focus to the first field marked aria-invalid after a failed
 * "next"/submit, so keyboard and screen-reader users land on the problem
 * (WCAG 3.3.1 / 2.4.3). Runs after React has rendered the new errors.
 */
export function focusFirstInvalid(root: ParentNode = document): void {
  if (typeof window === 'undefined') return;
  window.setTimeout(() => {
    const el = root.querySelector<HTMLElement>('[aria-invalid="true"]');
    el?.focus({ preventScroll: false });
  }, 50);
}
