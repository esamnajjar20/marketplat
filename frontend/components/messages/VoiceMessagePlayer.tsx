'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Play, Pause, AlertTriangle, AudioLines } from 'lucide-react';
import { cn } from '@/lib/utils';

import { Spinner } from '@/components/ui/spinner';
interface Props {
  src: string;
  /** 'mine' = on primary-colored bubble (light controls), 'theirs' = on card (dark controls). */
  variant?: 'mine' | 'theirs';
  className?: string;
  /** Called once when the source fails to load/decode (e.g. offline cache write). */
  onError?: () => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Compact voice-message player: play/pause, seekable progress bar, current /
 * total time, and a loading spinner. Deliberately replaces the native
 * <audio controls> element whose 60px minimum width and rounded grey chrome
 * looked out of place inside chat bubbles and collapsed on some Android
 * browsers.
 */
export function VoiceMessagePlayer({ src, variant = 'theirs', className, onError }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const errorNotifiedRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  // Do not fetch audio metadata for every voice note while rendering a page.
  // Start the request only after the user explicitly presses Play.
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const notifyError = useCallback(() => {
    setLoading(false);
    setError(true);
    if (!errorNotifiedRef.current) {
      errorNotifiedRef.current = true;
      onError?.();
    }
  }, [onError]);

  useEffect(() => {
    errorNotifiedRef.current = false;
    audioRef.current?.pause();
    setPlaying(false);
    setDuration(0);
    setCurrent(0);
    setLoading(false);
    setError(false);
  }, [src]);

  const toggle = useCallback(() => {
    const el = audioRef.current;
    if (!el || error) return;
    if (playing) {
      el.pause();
    } else {
      setLoading(true);
      void el.play().catch(notifyError);
    }
  }, [playing, error, notifyError]);

  const seekAt = useCallback(
    (clientX: number, track: HTMLDivElement) => {
      const el = audioRef.current;
      if (!el || !duration || error) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      el.currentTime = ratio * duration;
      setCurrent(ratio * duration);
    },
    [duration, error],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!duration || error) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekAt(event.clientX, event.currentTarget);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      seekAt(event.clientX, event.currentTarget);
    }
  };
  const onSeekKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || !duration || error) return;
    const step = event.shiftKey ? 10 : 2;
    let next: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = Math.min(duration, el.currentTime + step);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = Math.max(0, el.currentTime - step);
        break;
      case 'PageUp':
        next = Math.min(duration, el.currentTime + 10);
        break;
      case 'PageDown':
        next = Math.max(0, el.currentTime - 10);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = duration;
        break;
      default:
        return;
    }
    event.preventDefault();
    el.currentTime = next;
    setCurrent(next);
  };

  const pct = duration > 0 ? (current / duration) * 100 : 0;
  const isMine = variant === 'mine';

  const buttonClass = isMine
    ? 'bg-primary-foreground/20 hover:bg-primary-foreground/30 text-primary-foreground'
    : 'bg-primary/10 hover:bg-primary/20 text-primary';
  const timeColor = isMine ? 'text-primary-foreground/75' : 'text-muted-foreground';
  const trackBg = isMine ? 'bg-primary-foreground/25' : 'bg-muted';
  const fillBg = isMine ? 'bg-primary-foreground' : 'bg-primary';

  return (
    <div
      className={cn(
        'flex w-64 max-w-full items-center gap-3 rounded-xl border px-3 py-2.5',
        isMine ? 'border-primary-foreground/15 bg-primary-foreground/10' : 'border-border/70 bg-muted/40',
        className,
      )}
      dir="ltr"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="none"
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
          setLoading(false);
        }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
          if (audioRef.current) audioRef.current.currentTime = 0;
        }}
        onError={notifyError}
        onWaiting={() => setLoading(true)}
        onPlaying={() => setLoading(false)}
        onCanPlay={() => setLoading(false)}
      />
      <button
        type="button"
        onClick={toggle}
        disabled={error}
        aria-label={playing ? 'إيقاف مؤقت للتسجيل الصوتي' : 'تشغيل التسجيل الصوتي'}
        className={cn(
          'flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
          buttonClass,
          error && 'cursor-not-allowed opacity-50',
        )}
      >
        {error ? (
          <AlertTriangle className="h-4 w-4" />
        ) : loading && !playing ? (
          <Spinner size="sm" />
        ) : playing ? (
          <Pause className="h-4 w-4" fill="currentColor" />
        ) : (
          <Play className="h-4 w-4 translate-x-[1px]" fill="currentColor" />
        )}
      </button>

      <div className="min-w-0 flex-1">
        <div className={cn('mb-0.5 flex items-center justify-between gap-2 text-2xs font-semibold', timeColor)}>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <AudioLines className="h-3.5 w-3.5 shrink-0 opacity-80" />
            <span className="truncate">رسالة صوتية</span>
          </span>
          <span className="shrink-0 tabular-nums">{error ? '—' : duration > 0 ? formatTime(duration) : '--:--'}</span>
        </div>
        <div
          role="slider"
          aria-label="موضع تشغيل التسجيل الصوتي"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(current)}
          aria-valuetext={duration > 0 ? `${formatTime(current)} من ${formatTime(duration)}` : 'مدة التسجيل غير متاحة بعد'}
          aria-disabled={!duration || error}
          tabIndex={duration > 0 && !error ? 0 : -1}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onKeyDown={onSeekKeyDown}
          className={cn('flex min-h-11 select-none items-center py-2 touch-pan-y focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60', duration > 0 && !error ? 'cursor-pointer' : 'cursor-not-allowed opacity-60')}
        >
          <div className={cn('relative h-1.5 w-full overflow-hidden rounded-full', trackBg)}>
            <div
              className={cn('absolute inset-y-0 left-0 rounded-full', fillBg)}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
        <div className={cn('flex items-center justify-between text-[10px] font-medium tabular-nums', timeColor)}>
          <span>{formatTime(current)}</span>
          <span>{error ? 'تعذر التشغيل' : playing ? 'قيد التشغيل' : 'اضغط للاستماع'}</span>
        </div>
      </div>
    </div>
  );
}
