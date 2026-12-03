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
    && !message.fileUrl;

  // No content-visibility:auto on chat rows: off-screen rows were measured at an
  // estimated 112px, so scrollHeight changed while scrolling up and the thread
  // jumped. data-message-id lets ChatWindow anchor on a real, measured row.
  return (
    <div data-message-id={message.id} className={cn('flex w-full flex-col', tight ? 'mt-0.5' : 'mt-0')}>
      {showDay && <div className="my-3 flex justify-center"><span className="rounded-full border bg-card/90 px-3 py-0.5 text-2xs-tight font-medium text-muted-foreground shadow-sm">{now === null ? '—' : messageDayLabel(message.createdAt, now ? new Date(now) : new Date(0))}</span></div>}
      <div className={cn('group flex flex-col gap-1 max-w-[min(92%,28rem)] sm:max-w-[min(88%,32rem)]', isMine ? 'items-end self-end' : 'items-start self-start')}>
        <div className="flex items-center gap-1">
          {!isDeleted && !isLocalOnly && <MessageActionsMenu message={message} isMine={isMine} markPending={markPending} onMarkMessage={onMarkMessage} onDeleteRequest={onDeleteRequest} onReplyRequest={onReplyRequest} onToggleReaction={onToggleReaction} />}
          <div className={cn(
            'rounded-2xl text-sm transition-opacity',
            isImageOnly ? 'rounded-xl bg-transparent p-0 shadow-none' : 'px-4 py-2.5 shadow-sm',
            !isImageOnly && (isDeleted ? 'bg-muted text-muted-foreground italic' : isMine ? 'rounded-ee-sm bg-primary text-primary-foreground shadow-xs' : 'rounded-es-sm border border-border/80 bg-card text-foreground shadow-xs'),
            isOptimistic && 'opacity-60',
            clientStatus === 'queued' && 'opacity-100',
            clientStatus === 'failed' && 'opacity-80 ring-1 ring-destructive/40',
          )}>
            {message.replyToMessageId && (
              <div className={cn('mb-2 rounded-lg border-s-2 px-2 py-1 text-xs', isMine ? 'border-primary-foreground/70 bg-primary-foreground/10' : 'border-primary bg-muted/70')}>
                <p className="font-semibold opacity-90">رد على رسالة</p>
                <p className="max-w-64 truncate opacity-80">{message.replyToMessage?.deletedAt ? 'رسالة محذوفة' : message.replyToMessage?.body || 'رسالة أو مرفق'}</p>
              </div>
            )}
            <MessageMedia message={message} conversationId={conversationId} isMine={isMine} />
          </div>
        </div>
        {!isDeleted && (message.reactions?.length ?? 0) > 0 && (
          <div className={cn('flex flex-wrap gap-1', isMine ? 'justify-end' : 'justify-start')} aria-label="تفاعلات الرسالة">
            {message.reactions?.map((reaction) => (
              <button key={reaction.emoji} type="button" onClick={() => onToggleReaction({ messageId: message.id, emoji: reaction.emoji, active: !reaction.reactedByMe })} className={cn('min-h-8 rounded-full border px-2 py-0.5 text-xs transition-colors', reaction.reactedByMe ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground')} aria-label={`${reaction.emoji} ${reaction.count} تفاعل`}>{reaction.emoji} {reaction.count}</button>
            ))}
          </div>
        )}
        <MessageStatusBar message={message} isMine={isMine} />
        <MessageQueuedActions message={message} isRetrying={isRetrying} retryBlocked={retryBlocked} onRetryQueued={onRetryQueued} onDiscardQueued={onDiscardQueued} onCancelQueued={onCancelQueued} onEditQueued={onEditQueued} />
        {clientStatus === 'failed' && message.lastError && (
          <p className="px-1 text-2xs text-destructive/80">
            {classifyHttpConflict(message.lastError.status, message.lastError.message).message}
          </p>
        )}
      </div>
    </div>
  );
});
