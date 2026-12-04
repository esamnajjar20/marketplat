'use client';

import { memo, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Copy, Download, Pin, Reply, Star, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/shared/ui/DropdownMenu';
import { copyToClipboard } from '@/lib/copyToClipboard';
import { useLongPress } from '@/hooks/useLongPress';
import { downloadConversationMedia } from './MediaDownloadButton';
import type { DisplayMessage } from './messageTypes';

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

type Props = {
  message: DisplayMessage;
  conversationId: string;
  isMine: boolean;
  markPending: boolean;
  onMarkMessage: (input: { messageId: string; kind: 'star' | 'pin'; active: boolean }) => void;
  onDeleteRequest: (messageId: string) => void;
  onReplyRequest: (message: DisplayMessage) => void;
  onToggleReaction: (input: { messageId: string; emoji: string; active: boolean }) => void;
  /** The bubble content. It is laid over a press layer that opens the menu. */
  children: ReactNode;
  className?: string;
  bubbleClassName?: string;
};

/**
 * WhatsApp-style message menu. There is no per-message "⋮" button any more:
 * pressing the bubble (tap, long-press on touch, right-click, or
 * Enter/Space on the focused press layer) opens a floating menu with the
 * quick reactions on top and the actions below.
 */
export const MessageActionsMenu = memo(function MessageActionsMenu({
  message,
  conversationId,
  isMine,
  markPending,
  onMarkMessage,
  onDeleteRequest,
  onReplyRequest,
  onToggleReaction,
  children,
  className,
  bubbleClassName,
}: Props) {
  const [open, setOpen] = useState(false);
  // After "reply" the composer takes focus; do not hand it back to the bubble.
  const skipRefocusRef = useRef(false);
  const longPress = useLongPress({ onLongPress: () => setOpen(true) });
  const mediaKind: 'image' | 'audio' | 'file' | null = message.imageUrl
    ? 'image'
    : message.audioUrl
      ? 'audio'
      : message.fileUrl
        ? 'file'
        : null;

  // The bubble moves under a floating menu if the list scrolls; close instead.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', close, { capture: true });
  }, [open]);

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    // Radix opens triggers on pointerdown, which would pop the menu open in
    // the middle of a scroll gesture. We open on click / long-press instead.
    event.preventDefault();
    longPress.handlers.onPointerDown(event);
  }

  function handleClick(_event: MouseEvent<HTMLButtonElement>) {
    // Keyboard activation is handled by Radix (Enter / Space toggle); a click
    // that follows it only re-asserts `open`, so there is no double toggle.
    if (longPress.consumeFired()) return;
    setOpen(true);
  }

  async function handleCopy() {
    try {
      if (!(await copyToClipboard(message.body))) throw new Error('copy failed');
      toast.success('تم نسخ الرسالة');
    } catch {
      toast.error('تعذّر النسخ');
    }
  }

  async function handleDownload() {
    if (!mediaKind) return;
    try {
      await downloadConversationMedia(conversationId, message.id, mediaKind, mediaKind === 'file' ? message.fileName : undefined);
      toast.success('بدأ تحميل الملف');
    } catch {
      toast.error('تعذّر تحميل الملف. حاول مرة أخرى.');
    }
  }

  const itemClass = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm';

  return (
    <div className={cn('wa-bubble-press relative', className)}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="خيارات الرسالة"
            className={cn('wa-bubble-hit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)] focus-visible:ring-offset-1', bubbleClassName)}
            onPointerDown={handlePointerDown}
            onPointerMove={longPress.handlers.onPointerMove}
            onPointerUp={longPress.handlers.onPointerUp}
            onPointerCancel={longPress.handlers.onPointerCancel}
            onPointerLeave={longPress.handlers.onPointerLeave}
            onClick={handleClick}
            onContextMenu={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align={isMine ? 'end' : 'start'}
          sideOffset={8}
          collisionPadding={12}
          onCloseAutoFocus={(event) => {
            if (skipRefocusRef.current) {
              skipRefocusRef.current = false;
              event.preventDefault();
            }
          }}
          className="w-64 overflow-hidden rounded-2xl border-0 bg-card p-0 shadow-xl"
        >
          <div role="group" aria-label="التفاعلات" className="flex items-center justify-between gap-0.5 px-2 py-2">
            {REACTIONS.map((emoji) => {
              const existing = message.reactions?.find((reaction) => reaction.emoji === emoji);
              const active = Boolean(existing?.reactedByMe);
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`${active ? 'إزالة التفاعل' : 'تفاعل'} ${emoji}`}
                  aria-pressed={active}
                  onClick={() => {
                    onToggleReaction({ messageId: message.id, emoji, active: !active });
                    setOpen(false);
                  }}
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-full text-2xl transition-transform hover:scale-125 active:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)]',
                    active && 'bg-[var(--wa-accent)]/15',
                  )}
                >
                  {emoji}
                </button>
              );
            })}
          </div>
          <div className="border-t border-border/60 p-1">
            <DropdownMenuItem className={itemClass} onSelect={() => {
              skipRefocusRef.current = true;
              onReplyRequest(message);
            }}>
              <Reply className="h-4 w-4 text-muted-foreground" />الرد على الرسالة
            </DropdownMenuItem>
            {message.body && (
              <DropdownMenuItem className={itemClass} onSelect={() => void handleCopy()}>
                <Copy className="h-4 w-4 text-muted-foreground" />نسخ
              </DropdownMenuItem>
            )}
            {mediaKind && (
              <DropdownMenuItem className={itemClass} onSelect={() => void handleDownload()}>
                <Download className="h-4 w-4 text-muted-foreground" />تحميل
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className={itemClass} disabled={markPending} onSelect={() => onMarkMessage({ messageId: message.id, kind: 'star', active: !message.isStarredByMe })}>
              <Star className={cn('h-4 w-4 text-muted-foreground', message.isStarredByMe && 'fill-current text-amber-500')} />
              {message.isStarredByMe ? 'إلغاء التمييز' : 'تمييز الرسالة'}
            </DropdownMenuItem>
            <DropdownMenuItem className={itemClass} disabled={markPending} onSelect={() => onMarkMessage({ messageId: message.id, kind: 'pin', active: !message.isPinned })}>
              <Pin className={cn('h-4 w-4 text-muted-foreground', message.isPinned && 'fill-current')} />
              {message.isPinned ? 'إلغاء تثبيت الرسالة' : 'تثبيت الرسالة'}
            </DropdownMenuItem>
            {isMine && (
              <DropdownMenuItem className={cn(itemClass, 'text-destructive focus:text-destructive')} onSelect={() => onDeleteRequest(message.id)}>
                <Trash2 className="h-4 w-4" />حذف الرسالة
              </DropdownMenuItem>
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="wa-bubble-content">{children}</div>
    </div>
  );
});
