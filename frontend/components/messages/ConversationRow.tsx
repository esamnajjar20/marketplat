'use client';

import { memo, useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { SafeImage } from '@/components/shared/ui/SafeImage';
import { Pin, Archive, Trash2, ChevronDown, BellOff, Bell, Check, CheckCheck, Camera, Mic, FileText } from 'lucide-react';
import { useLongPress } from '@/hooks/useLongPress';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/shared/ui/DropdownMenu';
import { ROUTES } from '@/lib/constants';
import { formatRelativeTimeShort } from '@/lib/formatters';
import { useNowAfterMount } from '@/components/shared/cards/useNowAfterMount';
import { getAvatarUrl } from '@/lib/cloudinary';
import { cn } from '@/lib/utils';
import type { Conversation, ConversationListItem } from '@/types/conversation.types';

function otherParty(conversation: Conversation, userId: string | undefined) {
  return conversation.buyerId === userId ? conversation.seller : conversation.buyer;
}

function contextLabel(conversation: ConversationListItem): string | null {
  if (conversation.context?.title) return conversation.context.title;
  if (conversation.ad?.title) return conversation.ad.title;
  if (conversation.serviceRequest?.listing?.title) return conversation.serviceRequest.listing.title;
  return null;
}

function previewText(conversation: ConversationListItem): string {
  const last = conversation.lastMessage;
  if (!last) return contextLabel(conversation) ?? 'محادثة عامة';
  if (last.deletedAt) return 'تم حذف هذه الرسالة';
  const body = last.body?.trim() ?? '';
  if (body && body !== '📷' && body !== '🎤 رسالة صوتية') return body;
  if (last.imageUrl) return 'صورة';
  if (last.audioUrl) return 'رسالة صوتية';
  if (last.fileUrl) return last.fileName || 'ملف';
  return body || '…';
}

interface Props {
  conversation: ConversationListItem;
  userId?: string;
  selectedId?: string;
  isOnline: boolean;
  isFlagPending: boolean;
  isLast: boolean;
  onSetFlags: (input: { id: string; pinned?: boolean; archived?: boolean; mutedUntil?: string | null }) => void;
  onDelete: (id: string) => void;
}

export const ConversationRow = memo(function ConversationRow({
  conversation,
  userId,
  selectedId,
  isOnline,
  isFlagPending,
  isLast: _isLast,
  onSetFlags,
  onDelete,
}: Props) {
  void _isLast;
  const party = otherParty(conversation, userId);
  const avatar = getAvatarUrl(party.avatarUrl ?? '', 64);
  const isSelected = conversation.id === selectedId;
  const hasUnread = conversation.unreadCount > 0;
  const ctx = contextLabel(conversation);
  const settings = conversation.mySettings;
  // HYDRATION-SAFE: must match AdCard / ProductCard / ServiceListingCard.
  // The ?? Date.now() fallback defeated useNowAfterMount's null-before-mount
  // contract — server (S) and client (C) produced different `now`, and when
  // the S↔C delta crossed a relative-time bucket boundary React #418 fired.
  const now = useNowAfterMount(true, conversation.updatedAt);
  const muted = Boolean(
    settings?.mutedUntil &&
    now !== null &&
    new Date(settings.mutedUntil).getTime() > now,
  );

  const timeLabel = now !== null ? formatRelativeTimeShort(conversation.updatedAt, now) : '';
  const last = conversation.lastMessage;
  const lastIsMine = Boolean(userId && last && last.senderId === userId && !last.deletedAt);
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress({ onLongPress: () => setMenuOpen(true) });

  return (
    <div
      className={cn(
        'wa-inbox native-inbox-row group relative flex min-h-[4.75rem] items-center transition-colors',
        'hover:bg-black/[0.04] active:bg-black/[0.07] dark:hover:bg-white/[0.05] dark:active:bg-white/[0.08]',
        isSelected && 'bg-black/[0.06] dark:bg-white/[0.08]',
        '[content-visibility:auto] [contain-intrinsic-size:auto_72px]',
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <IntentPrefetchLink
        href={ROUTES.conversationDetail(conversation.id)}
        aria-current={isSelected ? 'page' : undefined}
        className="flex min-w-0 flex-1 items-center gap-3 px-4 touch-manipulation [-webkit-touch-callout:none] select-none" prefetch={false}
        onClick={(event) => {
          if (longPress.consumeFired()) event.preventDefault();
        }}
        {...longPress.handlers}
      >
        <div className="relative shrink-0">
          <div className="relative flex h-[52px] w-[52px] items-center justify-center overflow-hidden rounded-full bg-muted">
            <SafeImage variant="avatar" src={avatar} alt={party.name} fill className="object-cover" sizes="52px" />
          </div>
          {isOnline && (
            <span
              className="absolute bottom-0 end-0 h-3 w-3 rounded-full bg-[var(--wa-accent)] ring-2 ring-background"
              aria-label="متصل الآن"
              title="متصل الآن"
            />
          )}
        </div>

        {/* WhatsApp separates rows with a hairline that starts after the avatar. */}
        <div className="min-w-0 flex-1 border-b border-[var(--wa-divider)] py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="flex min-w-0 items-center gap-1.5 text-[16px] font-semibold leading-tight text-foreground">
              <span className="truncate">{party.name}</span>
            </p>
            {timeLabel && (
              <span className={cn('shrink-0 text-xs tabular-nums', hasUnread ? 'font-semibold text-[var(--wa-accent)]' : 'text-muted-foreground')}>
                {timeLabel}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1">
            <p className={cn('flex min-w-0 flex-1 items-center gap-1 text-sm leading-snug', hasUnread ? 'font-medium text-foreground' : 'text-muted-foreground')}>
              {lastIsMine && last && (
                last.readAt
                  ? <CheckCheck className="h-4 w-4 shrink-0 text-[var(--wa-tick-read)]" aria-label="تمت القراءة" />
                  : <Check className="h-4 w-4 shrink-0" aria-label="تم الإرسال" />
              )}
              {last && !last.deletedAt && !last.body?.trim() && last.imageUrl && <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              {last && !last.deletedAt && !last.body?.trim() && !last.imageUrl && last.audioUrl && <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              {last && !last.deletedAt && !last.body?.trim() && !last.imageUrl && !last.audioUrl && last.fileUrl && <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              <span className="truncate">{previewText(conversation)}</span>
            </p>
            <span className={cn('flex shrink-0 items-center gap-1.5', 'md:group-hover:hidden md:group-focus-within:hidden')}>
              {muted && <BellOff className="h-4 w-4 text-muted-foreground" aria-label="عدم الإزعاج" />}
              {settings?.pinnedAt && <Pin className="h-4 w-4 -rotate-45 text-muted-foreground" aria-label="مثبّتة" />}
              {hasUnread && (
                <span
                  aria-label={`${conversation.unreadCount} رسالة غير مقروءة`}
                  className={cn('flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold text-white', muted ? 'bg-muted-foreground' : 'bg-[var(--wa-accent)]')}
                >
                  {conversation.unreadCount > 9 ? '9+' : conversation.unreadCount}
                </span>
              )}
            </span>
          </div>
          {ctx && last && (
            <p className="mt-0.5 line-clamp-1 text-2xs-tight leading-tight text-muted-foreground/80">
              بخصوص: {ctx}
            </p>
          )}
        </div>
      </IntentPrefetchLink>

      {/* The menu is opened by long-press / right-click. On desktop a small
          chevron appears on hover (and for keyboard users on focus). */}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="absolute bottom-2 end-2 flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 max-md:pointer-events-none"
            aria-label={`خيارات محادثة ${party.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
          <DropdownMenuItem disabled={isFlagPending} onSelect={() => onSetFlags({ id: conversation.id, pinned: !settings?.pinnedAt })}>
            <Pin className="h-4 w-4" />{settings?.pinnedAt ? 'إلغاء تثبيت المحادثة' : 'تثبيت المحادثة'}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isFlagPending} onSelect={() => onSetFlags({ id: conversation.id, archived: !settings?.archivedAt })}>
            <Archive className="h-4 w-4" />{settings?.archivedAt ? 'إلغاء الأرشفة' : 'أرشفة المحادثة'}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isFlagPending} onSelect={() => onSetFlags({ id: conversation.id, mutedUntil: muted ? null : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() })}>
            {muted ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
            {muted ? 'تشغيل الإشعارات' : 'عدم الإزعاج لمدة 8 ساعات'}
          </DropdownMenuItem>
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onDelete(conversation.id)}>
            <Trash2 className="h-4 w-4" />حذف المحادثة
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
});
