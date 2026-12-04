'use client';

import { memo } from 'react';
import { AlertTriangle, Check, CheckCheck, Clock, Pin, Star } from 'lucide-react';
import { formatTime } from '@/lib/formatters';
import { cn } from '@/lib/utils';
import type { DisplayMessage } from './messageTypes';

type Props = {
  message: DisplayMessage;
  isMine: boolean;
  /** `overlay` = white text on a dark pill, used on top of images. */
  variant?: 'inline' | 'overlay';
  className?: string;
};

/**
 * WhatsApp-style message meta: star/pin marks, time, and delivery ticks
 * (one grey tick = sent, two blue ticks = read). Lives inside the bubble.
 */
export const MessageStatusBar = memo(function MessageStatusBar({ message, isMine, variant = 'inline', className }: Props) {
  const isOptimistic = message.id.startsWith('optimistic-');
  const status = message.clientStatus;
  const isDeleted = Boolean(message.deletedAt);
  const outgoingStatus = !isMine || isDeleted
    ? null
    : status === 'queued'
      ? 'بانتظار الاتصال'
      : status === 'sending' || isOptimistic
        ? 'جارٍ الإرسال'
        : status === 'failed'
          ? 'تعذّر الإرسال'
          : status === 'cancelled'
            ? 'الإرسال ملغى — المحتوى محفوظ'
            : message.readAt
              ? 'تمت القراءة'
              : 'تم الإرسال';
  const announceStatus = status === 'queued' || status === 'sending' || status === 'failed' || status === 'cancelled' || isOptimistic;
  const overlay = variant === 'overlay';
  const pending = status === 'queued' || status === 'sending' || isOptimistic;
  const broken = status === 'failed' || status === 'cancelled';
  const tickColor = overlay ? 'text-white' : 'text-[var(--wa-meta)]';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-[3px] text-[11px] leading-none tabular-nums',
        overlay ? 'rounded-full bg-black/45 px-1.5 py-[3px] text-white' : 'text-[var(--wa-meta)]',
        className,
      )}
    >
      {!isDeleted && message.isPinned && <Pin className="h-3 w-3" aria-hidden="true" />}
      {!isDeleted && message.isStarredByMe && <Star className="h-3 w-3 fill-current" aria-hidden="true" />}
      <span>{formatTime(message.createdAt)}</span>
      {outgoingStatus && (
        <>
          <span className="sr-only" role={announceStatus ? 'status' : undefined} aria-live={announceStatus ? 'polite' : undefined} aria-atomic={announceStatus ? 'true' : undefined}>{outgoingStatus}</span>
          {pending && <Clock className={cn('h-3 w-3', tickColor)} aria-hidden="true" />}
          {broken && <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />}
          {!pending && !broken && (
            message.readAt
              ? <CheckCheck className="h-4 w-4 text-[var(--wa-tick-read)]" aria-hidden="true" />
              : <Check className={cn('h-4 w-4', tickColor)} aria-hidden="true" />
          )}
        </>
      )}
    </span>
  );
});
