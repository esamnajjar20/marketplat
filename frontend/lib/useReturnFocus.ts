import * as React from 'react';

/**
 * Remembers the element that had focus when an overlay mounted and returns
 * focus to it on close. Radix does this only for overlays opened through its
 * own Trigger; many overlays here are controlled by a plain button, so focus
 * would otherwise fall back to <body> and keyboard users lose their place.
 */
export function useReturnFocus(userHandler?: (event: Event) => void) {
  const [opener] = React.useState<HTMLElement | null>(() =>
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null),
  );
  return React.useCallback(
    (event: Event) => {
      userHandler?.(event);
      if (event.defaultPrevented) return;
      if (opener && opener !== document.body && opener.isConnected) {
        event.preventDefault();
        opener.focus();
      }
    },
    [opener, userHandler],
  );
}
