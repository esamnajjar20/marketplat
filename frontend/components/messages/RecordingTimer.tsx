'use client';

import { memo, useEffect, useState } from 'react';

interface Props {
  startedAt: number | null;
}

function formatRecordingTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Isolates the 1 Hz recording clock from MessageInput.
 *
 * The composer owns many states (body, uploads, drafts, errors, etc.). A timer
 * update must not re-render that entire tree every second.
 */
export const RecordingTimer = memo(function RecordingTimer({ startedAt }: Props) {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (startedAt == null) {
      setSeconds(0);
      return;
    }

    const update = () => {
      setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-base tabular-nums text-[var(--wa-text)]" aria-live="polite" role="status">
      <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-500" aria-hidden />
      <span>{formatRecordingTime(seconds)}</span>
      <span className="ms-2 truncate text-xs text-[var(--wa-meta)]">جارٍ التسجيل…</span>
    </div>
  );
});
