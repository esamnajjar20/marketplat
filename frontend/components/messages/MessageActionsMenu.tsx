'use client';

import { memo } from 'react';
import { toast } from 'sonner';
import { MoreVertical, Copy, Pin, Star, Trash2, Reply } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/shared/ui/DropdownMenu';
import type { DisplayMessage } from './messageTypes';
import { copyToClipboard } from '@/lib/copyToClipboard';

type Props = {
  message: DisplayMessage;
  isMine: boolean;
  markPending: boolean;
  onMarkMessage: (input: { messageId: string; kind: 'star' | 'pin'; active: boolean }) => void;
  onDeleteRequest: (messageId: string) => void;
  onReplyRequest: (message: DisplayMessage) => void;
  onToggleReaction: (input: { messageId: string; emoji: string; active: boolean }) => void;
};

export const MessageActionsMenu = memo(function MessageActionsMenu({ message, isMine, markPending, onMarkMessage, onDeleteRequest, onReplyRequest, onToggleReaction }: Props) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-100 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 group-hover:opacity-100" aria-label="خيارات الرسالة">
          <MoreVertical className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="flex items-center gap-2 cursor-pointer" onClick={() => onReplyRequest(message)}>
          <Reply className="h-4 w-4" />الرد على الرسالة
        </DropdownMenuItem>
        {(['👍', '❤️', '😂', '😮', '😢', '🙏'] as const).map((emoji) => {
          const existing = message.reactions?.find((reaction) => reaction.emoji === emoji);
          return <DropdownMenuItem key={emoji} className="flex items-center gap-2 cursor-pointer" aria-label={`${existing?.reactedByMe ? 'إزالة التفاعل' : 'تفاعل'} ${emoji}`} onClick={() => onToggleReaction({ messageId: message.id, emoji, active: !existing?.reactedByMe })}>
            <span className="text-base">{emoji}</span>{existing?.reactedByMe ? 'إزالة التفاعل' : 'تفاعل'}
          </DropdownMenuItem>;
        })}
        <DropdownMenuItem className="flex items-center gap-2 cursor-pointer" disabled={markPending} onClick={() => onMarkMessage({ messageId: message.id, kind: 'star', active: !message.isStarredByMe })}>
          <Star className={cn('h-4 w-4', message.isStarredByMe && 'fill-current')} />
          {message.isStarredByMe ? 'إلغاء التمييز' : 'تمييز الرسالة'}
        </DropdownMenuItem>
        <DropdownMenuItem className="flex items-center gap-2 cursor-pointer" disabled={markPending} onClick={() => onMarkMessage({ messageId: message.id, kind: 'pin', active: !message.isPinned })}>
          <Pin className={cn('h-4 w-4', message.isPinned && 'fill-current')} />
          {message.isPinned ? 'إلغاء تثبيت الرسالة' : 'تثبيت الرسالة'}
        </DropdownMenuItem>
        <DropdownMenuItem className="flex items-center gap-2 cursor-pointer" onClick={async () => { try { if (!(await copyToClipboard(message.body))) throw new Error('copy failed'); toast.success('تم نسخ الرسالة'); } catch { toast.error('تعذّر النسخ'); } }}>
          <Copy className="h-4 w-4" />نسخ
        </DropdownMenuItem>
        {isMine && <DropdownMenuItem className="flex items-center gap-2 cursor-pointer text-destructive focus:text-destructive" onClick={() => onDeleteRequest(message.id)}>
          <Trash2 className="h-4 w-4" />حذف الرسالة
        </DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
