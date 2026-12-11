'use client';

import { WifiOff } from 'lucide-react';
import { useDataSaverControls } from '@/lib/useDataSaver';
import { cn } from '@/lib/utils';

/**
 * Toggle for reduced image weight on slow networks.
 * Mounted on settings/profile and optionally near ThemeToggle.
 */
export function DataSaverToggle({ className }: { className?: string }) {
  const { enabled, setEnabled } = useDataSaverControls();

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={() => setEnabled(!enabled)}
      // VISUAL-BATCH6-04: the copy sat inline beside the switch, so the
      // description wrapped into fragments on 390px. Stack copy above the
      // full-width switch row (the batch-4 section-level stack alone didn't
      // reach this row — the toggle carries its own copy).
      className={cn(
        'flex w-full flex-col gap-3 rounded-lg border bg-card px-4 py-3 text-start transition-colors hover:bg-muted/50',
        className,
      )}
    >
      <span className="flex items-center gap-3">
        <WifiOff className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span>
          <span className="block text-sm font-medium">توفير البيانات</span>
          <span className="block text-xs text-muted-foreground">
            صور أصغر بدون معاينة ضبابية — مناسب للشبكات الضعيفة
          </span>
        </span>
      </span>
      <span className="flex items-center justify-end">
      <span
        className={cn(
          'relative h-6 w-11 shrink-0 rounded-full transition-colors',
          enabled ? 'bg-primary' : 'bg-muted',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 h-5 w-5 rounded-full bg-background shadow transition-[inset-inline-start,box-shadow] duration-200',
            // `inset-inline-start-5` is not a valid
            // Tailwind 3.x class — the correct logical-property utility is
            // `start-5` (Tailwind maps `start-*` to inset-inline-start). The
            // previous strings matched no rule, so the knob sat at its
            // static-default (same) position in both states — the switch
            // looked broken: it toggled ARIA/filter behaviour correctly
            // but never moved visually. Verified against ScrollToTop's own
            // `start-4` (same utility family, works).
            enabled ? 'start-5' : 'start-0.5',
          )}
        />
      </span>
      </span>
    </button>
  );
}
