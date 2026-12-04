'use client';

import { memo } from 'react';
import { cn } from '@/lib/utils';
import { messageDayLabel } from '@/lib/messageUtils';
import { useNowAfterMount } from '@/components/shared/cards/useNowAfterMount';
import { classifyHttpConflict } from '@/lib/conflictClassifier';
import { MessageActionsMenu } from './MessageActionsMenu';
import { MessageMedia } from './MessageMedia';
import { MessageQueuedActions } from './MessageQueuedActions';
import { MessageStatusBar } from './MessageStatusBar';
import type { DisplayMessage } from './messageTypes';

export type { DisplayMessage } from './messageTypes';

interface Props {
  message: DisplayMessage;
  showDay: boolean;
  tight: boolean;
  isMine: boolean;
  conversationId: string;
  isRetrying: boolean;
  retryBlocked: boolean;
  markPending: boolean;
  onMarkMessage: (input: { messageId: string; kind: 'star' | 'pin'; active: boolean }) => void;
  onDeleteRequest: (messageId: string) => void;
  onReplyRequest: (message: DisplayMessage) => void;
  onToggleReaction: (input: { messageId: string; emoji: string; active: boolean }) => void;
  onRetryQueued: (queueId: number) => void;
  onDiscardQueued: (queueId: number) => void;
  onCancelQueued: (queueId: number) => void;
  onEditQueued: (message: DisplayMessage) => void;
}

export const ChatMessageRow = memo(function ChatMessageRow({ message, showDay, tight, isMine, conversationId, isRetrying, retryBlocked, markPending, onMarkMessage, onDeleteRequest, onReplyRequest, onToggleReaction, onRetryQueued, onDiscardQueued, onCancelQueued, onEditQueued }: Props) {
  // Keep the day separator identical during SSR and the first hydration render.
  // The shared clock publishes the real client time only after mount.
  const now = useNowAfterMount(true, message.createdAt);
  const isDeleted = Boolean(message.deletedAt);
  const isOptimistic = message.id.startsWith('optimistic-');
  const clientStatus = message.clientStatus;
  const isLocalOnly = isOptimistic || clientStatus === 'queued' || clientStatus === 'failed' || clientStatus === 'cancelled';
  const normalizedBody = message.body?.trim() ?? '';
  const hasVisibleBody = Boolean(normalizedBody && normalizedBody !== '📷' && normalizedBody !== '🎤 رسالة صوتية');
  const isImageOnly = Boolean(message.imageUrl || message.clientHasImage)
    && !hasVisibleBody
    && !message.audioUrl
    && !message.fileUrl
    && !isDeleted;
  const canOpenMenu = !isDeleted && !isLocalOnly;
  const reply = message.replyToMessage;
  const replyIsMine = reply ? (reply.senderId === message.senderId ? isMine : !isMine) : false;

  const bubbleClass = cn(
    'wa-bubble',
    isMine ? 'wa-bubble-out' : 'wa-bubble-in',
    !tight && (isMine ? 'wa-tail-end' : 'wa-tail-start'),
    isImageOnly ? 'p-[3px]' : 'px-[9px] pb-[7px] pt-[6px]',
    isDeleted && 'italic opacity-80',
    isOptimistic && 'opacity-70',
    clientStatus === 'failed' && 'ring-1 ring-destructive/50',
    'text-[14.2px] leading-[1.4]',
  );

  const content = (
    <>
      {reply && !isDeleted && (
        <div className={cn('mb-1 overflow-hidden rounded-md border-s-4 px-2 py-1 text-[13px]', replyIsMine ? 'border-[#53bdeb]' : 'border-[#06cf9c]', isMine ? 'bg-[var(--wa-quote-out)]' : 'bg-[var(--wa-quote-in)]')}>
          <p className={cn('text-xs font-semibold', replyIsMine ? 'text-[#53bdeb]' : 'text-[#06cf9c]')}>{replyIsMine ? 'أنت' : 'الطرف الآخر'}</p>
          <p className="line-clamp-2 break-words opacity-80">{reply.deletedAt ? 'رسالة محذوفة' : reply.body || 'رسالة أو مرفق'}</p>
        </div>
      )}
      {!reply && message.replyToMessageId && !isDeleted && (
        <div className="mb-1 rounded-md border-s-4 border-[#06cf9c] bg-[var(--wa-quote-in)] px-2 py-1 text-[13px]">
          <p className="text-xs font-semibold text-[#06cf9c]">رد على رسالة</p>
        </div>
      )}
      <MessageMedia
        message={message}
        conversationId={conversationId}
        isMine={isMine}
        meta={<MessageStatusBar message={message} isMine={isMine} variant={isImageOnly ? 'overlay' : 'inline'} />}
      />
    </>
  );

  // No content-visibility:auto on chat rows: off-screen rows were measured at an
  // estimated 112px, so scrollHeight changed while scrolling up and the thread
  // jumped. data-message-id lets ChatWindow anchor on a real, measured row.
  return (
    <div data-message-id={message.id} className={cn('flex w-full flex-col', tight ? 'mt-[2px]' : 'mt-2')}>
      {showDay && (
        <div className="my-2 flex justify-center">
          <span className="rounded-lg bg-[var(--wa-day-bg)] px-3 py-1 text-xs font-medium text-[var(--wa-day-fg)] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
            {now === null ? '—' : messageDayLabel(message.createdAt, now ? new Date(now) : new Date(0))}
          </span>
        </div>
      )}
      <div className={cn('flex min-w-0 max-w-[85%] flex-col sm:max-w-[75%] md:max-w-[65%]', isMine ? 'items-end self-end' : 'items-start self-start', (message.reactions?.length ?? 0) > 0 && !isDeleted && 'mb-3')}>
        {canOpenMenu ? (
          <MessageActionsMenu
            message={message}
            conversationId={conversationId}
            isMine={isMine}
            markPending={markPending}
            onMarkMessage={onMarkMessage}
            onDeleteRequest={onDeleteRequest}
            onReplyRequest={onReplyRequest}
            onToggleReaction={onToggleReaction}
            className={bubbleClass}
          >
            {content}
          </MessageActionsMenu>
        ) : (
          <div className={bubbleClass}>{content}</div>
        )}
        {!isDeleted && (message.reactions?.length ?? 0) > 0 && (
          <div className={cn('relative z-10 -mt-2.5 flex flex-wrap gap-1 px-2', isMine ? 'justify-end' : 'justify-start')} aria-label="تفاعلات الرسالة">
            {message.reactions?.map((reaction) => (
              <button
                key={reaction.emoji}
                type="button"
                onClick={() => onToggleReaction({ messageId: message.id, emoji: reaction.emoji, active: !reaction.reactedByMe })}
                className={cn(
                  'flex h-6 items-center gap-1 rounded-full border px-1.5 text-xs shadow-sm transition-colors',
                  reaction.reactedByMe ? 'border-[var(--wa-accent)]/50 bg-[var(--wa-out)] text-[var(--wa-text)]' : 'border-border/60 bg-[var(--wa-in)] text-[var(--wa-text)]',
                )}
                aria-label={`${reaction.emoji} ${reaction.count} تفاعل`}
              >
                <span className="text-sm leading-none">{reaction.emoji}</span>
                {reaction.count > 1 && <span className="tabular-nums text-[var(--wa-meta)]">{reaction.count}</span>}
              </button>
            ))}
          </div>
        )}
        <MessageQueuedActions message={message} isRetrying={isRetrying} retryBlocked={retryBlocked} onRetryQueued={onRetryQueued} onDiscardQueued={onDiscardQueued} onCancelQueued={onCancelQueued} onEditQueued={onEditQueued} />
        {(clientStatus === 'failed' || clientStatus === 'cancelled') && (
          <p className="px-1 pt-0.5 text-2xs text-destructive/90">
            {clientStatus === 'cancelled'
              ? 'الإرسال ملغى — المحتوى محفوظ'
              : message.lastError
                ? classifyHttpConflict(message.lastError.status, message.lastError.message).message
                : 'تعذّر الإرسال'}
          </p>
        )}
      </div>
    </div>
  );
});
