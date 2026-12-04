'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Play, Pause, AlertTriangle, Mic } from 'lucide-react';
import { cn } from '@/lib/utils';

import { Spinner } from '@/components/ui/spinner';
interface Props {
  src: string;
  /** 'mine' = outgoing bubble, 'theirs' = incoming bubble. Both use the WhatsApp palette. */
  variant?: 'mine' | 'theirs';
  className?: string;
  /** Called once when the source fails to load/decode (e.g. offline cache write). */
  onError?: () => void;
}

const BAR_COUNT = 34;

/** Deterministic pseudo-waveform so the same voice note always looks the same. */
function waveformBars(seed: string): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < BAR_COUNT; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    const r = ((h >>> 0) % 1000) / 1000;
    bars.push(Math.round(20 + r * 80));
  }
  return bars;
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
  const bars = useMemo(() => waveformBars(src), [src]);
  const playedBars = Math.round((pct / 100) * BAR_COUNT);

  return (
    <div className={cn('flex w-full min-w-[13.5rem] max-w-[17rem] items-center gap-2 py-0.5', className)} dir="ltr">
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
          'flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)] dark:hover:bg-white/10',
          error && 'cursor-not-allowed opacity-50',
        )}
      >
        {error ? (
          <AlertTriangle className="h-5 w-5" />
        ) : loading && !playing ? (
          <Spinner size="sm" />
        ) : playing ? (
          <Pause className="h-6 w-6" fill="currentColor" />
        ) : (
          <Play className="h-6 w-6 translate-x-[1px]" fill="currentColor" />
        )}
      </button>

      <div className="min-w-0 flex-1">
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
          className={cn('flex h-8 select-none items-center gap-[2px] touch-pan-y focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)]', duration > 0 && !error ? 'cursor-pointer' : 'cursor-default')}
        >
          {bars.map((height, index) => (
            <span
              key={index}
              className={cn('w-[3px] shrink-0 rounded-full transition-colors', index < playedBars ? 'bg-[var(--wa-accent)]' : 'bg-[var(--wa-meta)]/45')}
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
        <div className="flex items-center gap-1 text-[11px] tabular-nums text-[var(--wa-meta)]">
          <Mic className={cn('h-3 w-3', isMine ? 'text-[var(--wa-accent)]' : 'text-[var(--wa-tick-read)]')} aria-hidden />
          <span>{error ? 'تعذر التشغيل' : playing || current > 0 ? formatTime(current) : duration > 0 ? formatTime(duration) : '--:--'}</span>
        </div>
      </div>
    </div>
  );
}
