'use client';
import { HydrationSafeRelativeTime } from '@/components/shared/HydrationSafeRelativeTime';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { updateMessageReactionInCaches } from '@/hooks/useNotificationStream';
import { SafeImage } from '@/components/shared/ui/SafeImage';
import { AlertTriangle, ChevronRight, ChevronDown, MoreVertical, UserX, UserCheck, ShieldAlert, X as XIcon, Archive, Pin } from 'lucide-react';
import { toast } from 'sonner';
import { useSetConversationFlags, useMessageMarkMutation } from '@/hooks/mutations/useConversationMutations';
import { conversationsApi } from '@/api/conversations.api';
import {
  sameCalendarDay,
  isTightFollowUp,
} from '@/lib/messageUtils';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { Button } from '@/components/shared/ui/Button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/shared/ui/DropdownMenu';
import { MessageInput } from './MessageInput';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/shared/ui/Sheet';
import { useConversation, useMessages, useConversationMedia } from '@/hooks/queries/useConversations';
import { usePendingMessages } from '@/hooks/queries/usePendingMessages';
import { retryQueuedMessage, cancelQueuedMessage, discardQueuedMessage } from '@/lib/offlineMessagesQueue';
import { useIsUserBlocked } from '@/hooks/queries/useBlockedUsers';
import { useToggleUserBlock } from '@/hooks/mutations/useBlockedUsersMutations';
import { useDeleteMessage } from '@/hooks/mutations/useConversationMutations';
import { useAuthStore, selectUser } from '@/store/auth.store';
import dynamic from 'next/dynamic';
import { ROUTES } from '@/lib/constants';
import { safeBack } from '@/lib/navigation';
import { signalNavigationStart } from '@/components/shared/NavigationProgress';
import { getAvatarUrl, getThumbnailUrl, PLACEHOLDER_SVG } from '@/lib/cloudinary';
import { ChatMessageRow, type DisplayMessage } from './ChatMessageRow';
import { cn } from '@/lib/utils';
import type { Conversation, Message } from '@/types/conversation.types';

import { Spinner } from '@/components/ui/spinner';
import { safeStorageGet, safeStorageSet } from '@/lib/browserStorage';
import { ChatWindowSkeleton } from '@/components/messages/ChatWindowSkeleton';
// A smaller first page reduces the first response and the amount of DOM work
// on constrained mobile devices. Older messages remain available on demand.
const MESSAGES_PAGE_SIZE = 30;
const MessageMediaGallery = dynamic(
  () => import('./MessageMediaGallery').then((module) => module.MessageMediaGallery),
  {
    loading: () => (
      <div className="flex justify-center py-8 text-sm text-muted-foreground">جارٍ تحميل الوسائط…</div>
    ),
  },
);

interface Props {
  conversationId: string;
}

function otherParty(conversation: Conversation, userId: string | undefined) {
  return conversation.buyerId === userId ? conversation.seller : conversation.buyer;
}

/**
 * FEAT-OFFLINE-MSG: رسالة معروضة قد تكون حقيقية (من useMessages) أو
 * محلية بحتة — إما تفاؤلية (useSendMessage's onMutate، id بادئتها
 * `optimistic-`) أو مُصفّفة أوفلاين حقًا (usePendingMessages، id بادئتها
 * `queued-`، مصدرها IndexedDB عبر sw.js لا الذاكرة، فتنجو من إعادة تحميل
 * الصفحة). clientStatus يميّز الحالة الثانية عن رسالة حقيقية مؤكَّدة؛
 * queueId/lastError لا يُستخدَمان إلا لحالتَي queued/failed لتفعيل زر
 * إعادة المحاولة/الحذف.
 */

/**
 * ChatWindow — Epic 5, the thread view at /messages/:id. Replaces the
 * redirect-to-/messages stub that's been there since FIX AUDIT-V4-03
 * (see app/(protected)/messages/[id]/page.tsx's own comment).
 *
 * Trust & safety follow-up: adds a block/unblock action for the other
 * party, since sendMessage/startFromAd both 403 with USER_BLOCKED once
 * either side has blocked the other (conversations.service.ts) — the
 * composer disables itself the moment that's true, rather than only
 * surfacing it as an error toast after a failed send.
 *
 * DESKTOP-SPLIT-01: this used to own its own border/rounded/height
 * frame, correct when it was the only thing on the page (mobile, or
 * desktop before the split-view existed). It's now rendered inside
 * (protected)/messages/layout.tsx's right-hand pane on >=lg, which
 * already provides that frame for both panes together — a nested
 * border here would double up. The h-full below fills whatever height
 * the caller's wrapper provides instead of computing its own from the
 * viewport, so it behaves the same standalone (viewport-derived
 * wrapper on mobile) or inside the split layout (flex-derived wrapper
 * on desktop) without ChatWindow needing to know which.
 *
 * The back-button's lg:hidden (was sm:hidden) is the other half of
 * this change: below lg there's no sidebar to return to visually, so
 * back navigation matters; at lg and above the sidebar in
 * messages/layout.tsx is already on screen, so a back arrow inside
 * the thread itself would be redundant.
 *
 * FIX UX-GAP-03: this used to fetch only the latest 50 messages with
 * no way to reach anything older — a long negotiation thread just
 * lost its own beginning with no signal that earlier messages
 * existed. "تحميل رسائل أقدم" fetches subsequent backend pages (the
 * API returns newest-first — page 2 is the next-older 50, not a
 * bigger page 1) and merges them into the live page-1 result, deduped
 * by message id since the live page keeps polling and could overlap
 * with an older page at the boundary. Scroll position is anchored on
 * the height delta so prepending older messages doesn't yank the
 * user's current reading position down the thread.
 */
export function ChatWindow({ conversationId }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore(selectUser);
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialScrollConversationRef = useRef<string | null>(null);
  const initialScrollFrameRef = useRef<number | null>(null);
  // Anchored on a real message row (id + its offset from the pane top), not on a
  // raw scrollTop number that goes stale while the older page is in flight.
  const pendingScrollAnchorRef = useRef<{ id: string; top: number } | null>(null);
  const [confirmBlockOpen, setConfirmBlockOpen] = useState(false);
  const [showSafetyTip, setShowSafetyTip] = useState(false);
  const [showMedia, setShowMedia] = useState(false);
  const [replyMessage, setReplyMessage] = useState<Message | null>(null);
  const {
    data: conversation,
    isLoading: conversationLoading,
    isError: conversationError,
    refetch: refetchConversation,
    dataUpdatedAt: conversationUpdatedAt,
  } = useConversation(conversationId);
  const {
    data: messagesPage,
    isLoading: messagesLoading,
    isError: messagesError,
    refetch: refetchMessages,
    isFetching: messagesFetching,
  } = useMessages(conversationId, {
    limit: MESSAGES_PAGE_SIZE,
    // The inbox uses cursor pagination; the initial page does not need the
    // full-thread COUNT query just to discover whether older rows exist.
    cursor: true,
  });
  const party = conversation ? otherParty(conversation, user?.id) : null;
  const isBlocked = useIsUserBlocked(party?.id ?? '', {
    initialStatus: typeof conversation?.isBlockedByMe === 'boolean'
      ? conversation.isBlockedByMe
      : undefined,
    initialStatusUpdatedAt: conversationUpdatedAt,
    // Normal list/detail responses include this status. Only fall back to
    // the single-user endpoint for an old/offline cached conversation that
    // predates the field; never fetch the full blocked-users list here.
    enabled: Boolean(party) && typeof conversation?.isBlockedByMe !== 'boolean',
  });
  const isPartyOnline = Boolean(conversation?.otherPartyPresence?.online);
  const { mutate: toggleBlock, isPending: togglingBlock } = useToggleUserBlock();
  const { mutate: deleteMessage, isPending: deletingMessage } = useDeleteMessage(conversationId);
  const [confirmDeleteMessageId, setConfirmDeleteMessageId] = useState<string | null>(null);
  const { mutate: setFlags, isPending: flagsPending } = useSetConversationFlags();
  const { mutate: markMessage } = useMessageMarkMutation(conversationId);
  const [pendingMarkMessageId, setPendingMarkMessageId] = useState<string | null>(null);
  const { data: mediaItems = [], isLoading: mediaLoading } = useConversationMedia(conversationId, showMedia);
  const pendingQueued = usePendingMessages(conversationId);

  // Show the safety reminder once when entering a thread, then remove it
  // automatically so it never becomes permanent visual noise. sessionStorage
  // keeps it from reappearing when the user briefly remounts the thread.
  useEffect(() => {
    if (typeof window === 'undefined' || !conversationId) return;
    const key = `chat-safety-tip:${conversationId}`;
    if (safeStorageGet(key, 'session')) return;
    setShowSafetyTip(true);
    safeStorageSet(key, '1', 'session');
    const timer = window.setTimeout(() => setShowSafetyTip(false), 9000);
    return () => window.clearTimeout(timer);
  }, [conversationId]);
  const [retryingQueueId, setRetryingQueueId] = useState<number | null>(null);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Older messages use an opaque (createdAt,id) cursor rather than OFFSET.
  // `olderCursorToFetch` is null until the user explicitly asks for older rows.
  const [olderCursorToFetch, setOlderCursorToFetch] = useState<string | null>(null);
  const [olderMessages, setOlderMessages] = useState<Message[]>([]);
  const [nextOlderCursor, setNextOlderCursor] = useState<string | null>(null);
  const [hasLoadedOlder, setHasLoadedOlder] = useState(false);

  const { data: olderPageData, isFetching: fetchingOlder, isError: olderPageError, refetch: refetchOlder } = useMessages(
    conversationId,
    olderCursorToFetch !== null
      ? { before: olderCursorToFetch, limit: MESSAGES_PAGE_SIZE }
      : { before: '__disabled__', limit: MESSAGES_PAGE_SIZE },
  );

  function captureMessageScrollAnchor() {
    const el = scrollRef.current;
    if (!el) return;
    const paneTop = el.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find((candidate) => candidate.getBoundingClientRect().bottom > paneTop + 8);
    pendingScrollAnchorRef.current = row?.dataset.messageId
      ? { id: row.dataset.messageId, top: row.getBoundingClientRect().top - paneTop }
      : null;
  }

  useEffect(() => {
    if (olderCursorToFetch === null || !olderPageData) return;
    const knownIds = new Set([
      ...olderMessages.map((message) => message.id),
      ...(messagesPage?.items ?? []).map((message) => message.id),
    ]);
    const fresh = olderPageData.items.filter((message) => !knownIds.has(message.id));
    if (fresh.length > 0) {
      // Capture at the last moment before the DOM grows, so a user who kept
      // scrolling while the request was in flight is anchored where they are now.
      captureMessageScrollAnchor();
      setOlderMessages((prev) => {
        const previousIds = new Set(prev.map((message) => message.id));
        const additions = fresh.filter((message) => !previousIds.has(message.id));
        return additions.length ? [...additions, ...prev] : prev;
      });
    } else {
      // Do not leave an anchor armed when the cursor returned only duplicates.
      pendingScrollAnchorRef.current = null;
    }
    setNextOlderCursor(olderPageData.meta.nextCursor ?? null);
    setHasLoadedOlder(true);
    // Disable the query again; the next click explicitly requests the
    // frontier stored in nextOlderCursor. This avoids auto-fetching the
    // entire history just because the previous cursor advanced.
    setOlderCursorToFetch(null);
  }, [olderCursorToFetch, olderPageData, olderMessages, messagesPage?.items]);

  const liveMessages = messagesPage?.items ?? [];
  // FIX UX-GAP-03 (dedup bug): the effect above only deduped a newly
  // fetched older page against `olderMessages`' own prior state — it
  // never checked against `liveMessages`, so a message id present in
  // both (e.g. the live page's oldest item lands on an older page's
  // newest slot, a real possibility since both are independent fetches
  // hitting a list that can shift between them) rendered twice. Filter
  // olderMessages against the live set here, where both are actually
  // known together, rather than trying to guess it inside the effect.
  const liveIds = new Set(liveMessages.map((m) => m.id));
  // FEAT-OFFLINE-MSG: rسائل مُصفّفة أوفلاين (pending/failed) تُلحَق دائمًا
  // بالنهاية — قوائم الطابور مرتّبة أصلاً بـ queuedAt تصاعديًا (انظر
  // listQueuedMessages)، وهي بالضرورة أحدث من أي رسالة حقيقية مؤكَّدة
  // وصلت السيرفر فعلاً.
  const queuedMessages: DisplayMessage[] = pendingQueued.map((q) => ({
    id: `queued-${q.queueId}`,
    conversationId,
    senderId: user?.id ?? '',
    body: q.body,
    // Offline image bodies live as FormData in the SW queue — no blob URL
    // here; hasImage surfaces a placeholder chip in the bubble.
    imageUrl: null,
    readAt: null,
    deletedAt: null,
    createdAt: new Date(q.queuedAt).toISOString(),
    clientStatus: q.status === 'pending' ? 'queued' : q.status,
    queueId: q.queueId,
    lastError: q.lastError,
    // DisplayMessage allows extra fields via intersection; stamp for UI.
    ...(q.hasImage ? { clientHasImage: true as const } : {}),
    ...(q.hasAudio ? { clientHasAudio: true as const } : {}),
    ...(q.hasFile ? { clientHasFile: true as const, clientFileName: q.fileName } : {}),
  })) as DisplayMessage[];
  const messages: DisplayMessage[] = [
    ...olderMessages.filter((m) => !liveIds.has(m.id)),
    ...liveMessages,
    ...queuedMessages,
  ];

  // Keep the retry control locked until the service worker confirms the
  // queue state has moved away from failed/cancelled. The previous `finally`
  // cleared this state as soon as postMessage returned, which made the spinner
  // nearly invisible and allowed rapid double-clicks to enqueue duplicate
  // retry commands. The timeout is only a safety valve if the worker cannot
  // notify this page; the queued payload itself remains untouched.
  useEffect(() => {
    if (retryingQueueId === null) return;
    const item = pendingQueued.find((queued) => queued.queueId === retryingQueueId);
    if (!item || item.status === 'pending') {
      if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
      setRetryingQueueId(null);
    }
  }, [pendingQueued, retryingQueueId]);

  useEffect(() => () => {
    if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
  }, [conversationId]);

  const handleRetryQueued = useCallback((queueId: number) => {
    // One in-flight retry at a time; a second click cannot race the first.
    if (retryingQueueId !== null) return;
    setRetryingQueueId(queueId);
    if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
    retryTimeoutRef.current = setTimeout(() => {
      retryTimeoutRef.current = null;
      setRetryingQueueId(null);
    }, 10000);
    retryQueuedMessage(queueId).catch(() => {
      if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
      setRetryingQueueId(null);
    });
  }, [retryingQueueId]);

  const handleCancelQueued = useCallback((queueId: number) => {
    void cancelQueuedMessage(queueId);
  }, []);

  const handleDiscardQueued = useCallback((queueId: number) => {
    discardQueuedMessage(queueId);
  }, []);

  // HYDRATION/RENDER-SAFE: these MUST be declared above the early returns
  // below. If they were placed after `if (conversationLoading) return...`,
  // React would see N hooks on the loading render and N+2 on the loaded
  // render, triggering "Rendered more hooks than during the previous render".
  const handleMarkMessage = useCallback((input: { messageId: string; kind: 'star' | 'pin'; active: boolean }) => {
    setPendingMarkMessageId(input.messageId);
    markMessage(input, { onSettled: () => setPendingMarkMessageId(null) });
  }, [markMessage]);

  const handleReplyRequest = useCallback((message: DisplayMessage) => {
    if (message.deletedAt || message.id.startsWith('optimistic-') || message.id.startsWith('queued-')) return;
    setReplyMessage(message);
  }, []);

  const handleToggleReaction = useCallback(async (input: { messageId: string; emoji: string; active: boolean }) => {
    try {
      const response = input.active
        ? await conversationsApi.addReaction(conversationId, input.messageId, input.emoji)
        : await conversationsApi.removeReaction(conversationId, input.messageId, input.emoji);
      // Apply the server's exact state now so the reaction shows even if the
      // realtime stream is disconnected. The later SSE event carries the same
      // absolute count, so applying both is idempotent.
      const state = response?.data?.data;
      if (state) {
        updateMessageReactionInCaches(queryClient, conversationId, input.messageId, state.emoji, state.count, state.reactedByMe);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحديث التفاعل');
    }
  }, [conversationId, queryClient]);

  const handleEditQueued = useCallback((message: DisplayMessage) => {
    window.dispatchEvent(new CustomEvent('offline-message-edit', {
      detail: { conversationId, body: message.body === '📷' || message.body === '🎤 رسالة صوتية' ? '' : message.body },
    }));
    toast.message('المحتوى موجود في المحرر', {
      description: 'عدّل النص ثم أرسل رسالة جديدة. الرسالة السابقة محفوظة حتى تقرر حذفها.',
    });
  }, [conversationId]);
  // Whether another older cursor exists. The live window supplies the
  // first cursor; every subsequent click advances nextOlderCursor.
  const hasMoreOlder = Boolean(
    hasLoadedOlder ? nextOlderCursor : messagesPage?.meta?.nextCursor,
  );

  // SW-FIX-CHAT-SCROLL-ANCHOR: the old version measured scrollHeight before
  // the setOlderPage state change and tried to restore the offset inside a
  // requestAnimationFrame — but that rAF fired before the network fetch for
  // the older page had even settled, so scrollHeight was unchanged, the
  // offset restoration was a no-op, and when the fetch actually arrived
  // ~300ms later the DOM grew above the user's reading position and threw
  // them forward. Anchor + useLayoutEffect keyed to olderMessages.length
  // runs synchronously after the commit that includes the new rows, before
  // paint, with the correct post-prepend scrollHeight.
  function handleLoadOlder() {
    if (fetchingOlder) return;
    if (olderPageError) {
      void refetchOlder();
      return;
    }
    const cursor = (hasLoadedOlder ? nextOlderCursor : messagesPage?.meta?.nextCursor) ?? null;
    if (!cursor) return;
    setOlderCursorToFetch(cursor);
  }

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = pendingScrollAnchorRef.current;
    if (!el || !anchor) return;
    pendingScrollAnchorRef.current = null;
    const row = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find((candidate) => candidate.dataset.messageId === anchor.id);
    if (!row) return;
    // Move by the anchor row's drift only, relative to where the pane is now.
    const drift = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.top;
    if (drift !== 0) el.scrollTop += drift;
  }, [olderMessages.length]);

  // FIX CHAT-AUTOSCROLL-CONTEXT-01: only auto-scroll to the newest
  // message when the user is already near the bottom. The previous
  // version called scrollIntoView unconditionally on every new-message
  // event, which in an active conversation yanked the user away from
  // whatever they were reading — e.g. scrolling back through a long
  // negotiation while the other party keeps sending. That's the same
  // bug Slack/WhatsApp/Telegram all solved long ago with exactly this
  // guard. Refs (not state) so the scroll listener doesn't cause a
  // re-render on every scroll event.
  const isNearBottomRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const prevLiveCountRef = useRef(0);

  // FIX CHAT-SWITCH-OLDER-LEAK-01: older pagination state is local and
  // must not survive navigation between threads (A's page-3 rows would
  // otherwise merge into B). Also reset near-bottom so the new thread
  // opens following the latest messages.
  useEffect(() => {
    setOlderCursorToFetch(null);
    setNextOlderCursor(null);
    setHasLoadedOlder(false);
    setOlderMessages([]);
    setReplyMessage(null);
    pendingScrollAnchorRef.current = null;
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
    prevLiveCountRef.current = 0;
  }, [conversationId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      // 150px threshold — generous enough that a small accidental
      // scroll doesn't disable the "follow new messages" behaviour,
      // tight enough that reading history definitely does.
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const near = distanceFromBottom < 150;
      isNearBottomRef.current = near;
      if (near) setShowJumpToLatest(false);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Load the next older page before the user reaches the top, so history
  // arrives while they are still reading and scrolling never stalls on a button.
  // The button below stays as the fallback (errors, short threads, no observer).
  const topSentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === 'undefined') return;
    if (messagesLoading || !hasMoreOlder || fetchingOlder || olderPageError) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !isNearBottomRef.current) handleLoadOlder();
      },
      { root, rootMargin: '600px 0px 0px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
    // handleLoadOlder only reads the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messagesLoading, hasMoreOlder, fetchingOlder, olderPageError, olderMessages.length, conversationId]);

  // Always open a thread at its newest message, including when navigating
  // between conversations whose cached pages happen to have the same length.
  // Two animation frames let React commit the rows and the browser calculate
  // the scrollable height before positioning; ResizeObserver below keeps the
  // bottom pinned while media/fonts finish expanding the last messages.
  useLayoutEffect(() => {
    if (messagesLoading || initialScrollConversationRef.current === conversationId) return;
    const container = scrollRef.current;
    if (!container) return;
    initialScrollConversationRef.current = conversationId;
    isNearBottomRef.current = true;
    const firstFrame = window.requestAnimationFrame(() => {
      initialScrollFrameRef.current = window.requestAnimationFrame(() => {
        const current = scrollRef.current;
        if (current && initialScrollConversationRef.current === conversationId) {
          current.scrollTop = current.scrollHeight;
        }
        initialScrollFrameRef.current = null;
      });
    });
    initialScrollFrameRef.current = firstFrame;
    return () => {
      if (initialScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(initialScrollFrameRef.current);
        initialScrollFrameRef.current = null;
      }
    };
  }, [conversationId, messagesLoading]);

  // Keep the viewport at the latest message while it is already pinned there.
  // This covers image/video dimensions becoming known after the initial render,
  // without pulling a user away from older messages when they scroll upward.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const resizeObserver = new ResizeObserver(() => {
      if (!isNearBottomRef.current) return;
      container.scrollTop = container.scrollHeight;
    });
    const observeChildren = () => {
      Array.from(container.children).forEach((child) => resizeObserver.observe(child));
    };
    observeChildren();
    const mutationObserver = new MutationObserver(() => observeChildren());
    mutationObserver.observe(container, { childList: true, subtree: false });
    return () => {
      mutationObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, [conversationId]);

  useEffect(() => {
    const total = liveMessages.length + queuedMessages.length;
    const grew = total > prevLiveCountRef.current;
    prevLiveCountRef.current = total;
    if (isNearBottomRef.current) {
      // Scroll only the message pane. scrollIntoView() also scrolls ancestor
      // containers (including the document) on some mobile browsers, which
      // can move the conversation context/header out of view and leave a gap.
      const container = scrollRef.current;
      if (container) container.scrollTop = container.scrollHeight;
      setShowJumpToLatest(false);
    } else if (grew) {
      // FIX CHAT-JUMP-LATEST-01: user is reading history — offer a control
      // instead of yanking scroll.
      setShowJumpToLatest(true);
    }
    // FEAT-OFFLINE-MSG: a message queued while offline (usePendingMessages)
    // should scroll into view the same way a normally-sent one does —
    // still gated by the same near-bottom check above.
  }, [liveMessages.length, queuedMessages.length]);

  if (conversationLoading) {
    return <ChatWindowSkeleton />;
  }

  if (conversationError || !conversation || !party) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <AlertTriangle className="h-10 w-10 text-muted-foreground" />
        <p className="text-destructive">تعذّر تحميل المحادثة</p>
        <div className="flex items-center gap-2">
          {/* Same retry affordance the messages-list error branch below
              already had — a failed conversation fetch previously offered
              no way back short of leaving the page. */}
          <Button variant="outline" size="sm" onClick={() => void refetchConversation()}>
            إعادة المحاولة
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <IntentPrefetchLink href={ROUTES.messages} prefetch={false}>
              العودة للمحادثات
            </IntentPrefetchLink>
          </Button>
        </div>
      </div>
    );
  }

  const avatar = getAvatarUrl(party.avatarUrl ?? '', 40);

  function handleToggleBlock() {
    if (!party) return;
    // Unblocking needs no confirmation (reversible, low-stakes); only
    // blocking — which also cuts off this thread — is confirmed first.
    if (isBlocked) {
      toggleBlock(party.id);
    } else {
      setConfirmBlockOpen(true);
    }
  }

  const contextCard = conversation
    ? conversation.context ?? (conversation.ad
        ? {
            type: 'ad' as const,
            id: conversation.ad.id,
            title: conversation.ad.title,
            imageUrl: conversation.ad.images?.[0] ?? null,
            url: ROUTES.adDetail(conversation.ad.id),
          }
        : conversation.serviceRequest?.listing
          ? {
              type: 'service' as const,
              id: conversation.serviceRequest.listing.id,
              title: conversation.serviceRequest.listing.title,
              imageUrl: conversation.serviceRequest.listing.images?.[0] ?? null,
              url: ROUTES.serviceDetail(conversation.serviceRequest.listing.id),
            }
          : null)
    : null;


  return (
    <div
      data-chat-thread
      className="native-chat-thread wa-thread relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--wa-bg)]"
    >
      <Sheet open={showMedia} onOpenChange={setShowMedia}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>وسائط المحادثة</SheetTitle>
            <SheetDescription>الصور والتسجيلات الصوتية والملفات المرسلة في هذه المحادثة.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
              {showMedia ? (
                <MessageMediaGallery
                  items={mediaItems}
                  queuedItems={pendingQueued}
                  conversationId={conversationId}
                  loading={mediaLoading}
                />
              ) : null}
            </div>
        </SheetContent>
      </Sheet>
      <div className="sticky top-0 z-10 flex items-center gap-1 bg-[var(--wa-header)] px-1.5 py-1.5 text-[var(--wa-text)] shadow-[0_1px_0_var(--wa-divider)]">
        {/* Return to the previous same-origin page when available; a direct
            conversation link falls back to the messages inbox instead of
            sending the user back to an external site. */}
        <button
          type="button"
          onClick={() => safeBack(router, ROUTES.messages, signalNavigationStart)}
          className="md:hidden flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] transition-colors hover:bg-black/5 active:bg-black/10 dark:hover:bg-white/10"
          aria-label="رجوع للمحادثات"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
        <button type="button" onClick={() => setShowMedia(true)} aria-label="عرض وسائط المحادثة" title="وسائط المحادثة" className="relative ms-1 h-10 w-10 shrink-0 overflow-hidden rounded-full bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)]">
            <SafeImage variant="avatar" src={avatar} alt={party.name} fill className="object-cover" sizes="40px" />
            {isPartyOnline && (
              <span
                className="absolute bottom-0 end-0 w-3 h-3 rounded-full bg-[var(--wa-accent)] ring-2 ring-[var(--wa-header)]"
                aria-label="متصل الآن"
                title="متصل الآن"
              />
            )}
          </button>
        <IntentPrefetchLink prefetch={false} href={ROUTES.userProfile(party.id)} className="min-w-0 flex-1 ps-2 transition-opacity hover:opacity-80">
          <div className="min-w-0 flex-1">
            <h1 className="line-clamp-1 text-[16px] font-semibold leading-tight">{party.name}</h1>
            {/* DESIGN-PASS MSG-01: "بخصوص: {title}" dropped here — the
                ad-context strip above (when conversation.ad exists)
                already shows that title next to a thumbnail, so this
                second line would repeat it verbatim right below.
                Online status now always gets this line when the ad
                strip is showing, instead of losing it to the ad
                condition it used to share an else-if with. */}
            {isPartyOnline ? (
              <p className="line-clamp-1 text-xs text-[var(--wa-meta)]">متصل الآن</p>
            ) : conversation?.otherPartyPresence?.lastSeenAt ? (
              <p className="line-clamp-1 text-xs text-[var(--wa-meta)]">آخر ظهور {<HydrationSafeRelativeTime date={conversation?.otherPartyPresence?.lastSeenAt} />}</p>
            ) : null}
          </div>
        </IntentPrefetchLink>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] transition-colors hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="خيارات المحادثة — حظر أو إدارة"
            >
              <MoreVertical className="h-5 w-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={flagsPending}
              className="flex items-center gap-2 cursor-pointer"
              onClick={() =>
                setFlags({ id: conversationId, pinned: !conversation.mySettings?.pinnedAt })
              }
            >
              <Pin className="h-4 w-4" />
              {conversation.mySettings?.pinnedAt ? 'إلغاء التثبيت' : 'تثبيت المحادثة'}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={flagsPending}
              className="flex items-center gap-2 cursor-pointer"
              onClick={() =>
                setFlags({ id: conversationId, archived: !conversation.mySettings?.archivedAt })
              }
            >
              <Archive className="h-4 w-4" />
              {conversation.mySettings?.archivedAt ? 'إلغاء الأرشفة' : 'أرشفة المحادثة'}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={togglingBlock}
              onClick={handleToggleBlock}
              className={cn(
                'flex items-center gap-2 cursor-pointer',
                !isBlocked && 'text-destructive focus:text-destructive'
              )}
            >
              {isBlocked ? <UserCheck className="h-4 w-4" /> : <UserX className="h-4 w-4" />}
              {isBlocked ? 'إلغاء حظر المستخدم' : 'حظر المستخدم'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {contextCard && (
        <IntentPrefetchLink
          prefetch={false}
          href={contextCard.url}
          className="flex shrink-0 items-center gap-2.5 border-b border-[var(--wa-divider)] bg-[var(--wa-header)] px-3 py-2 transition-colors hover:brightness-95"
        >
          <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-muted">
            <SafeImage
              src={contextCard.imageUrl ? getThumbnailUrl(contextCard.imageUrl, 88, 88) : PLACEHOLDER_SVG}
              alt={contextCard.title}
              fill
              className="object-cover"
              sizes="44px"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm-tight font-semibold leading-tight line-clamp-1 text-[var(--wa-text)]">{contextCard.title}</p>
            <p className="text-xs text-[var(--wa-meta)]">
              {contextCard.type === 'ad' ? 'بخصوص الإعلان' : contextCard.type === 'product' ? 'بخصوص المنتج' : 'بخصوص الخدمة'}
            </p>
          </div>
          {'price' in contextCard && contextCard.price != null ? (
            <span className="shrink-0 rounded-full bg-[var(--wa-accent)]/15 px-2.5 py-1 text-sm-tight font-bold text-[var(--wa-accent-strong)] dark:text-[var(--wa-accent)]">
              {String(contextCard.price)}
            </span>
          ) : null}
        </IntentPrefetchLink>
      )}
      {showSafetyTip && (
        <div
          role="note"
          className="mx-auto mt-2 flex w-[calc(100%-1.5rem)] max-w-xl shrink-0 items-start gap-2 rounded-lg bg-[#fff5c4] px-3 py-2 text-xs leading-relaxed text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] dark:bg-[#182229] dark:text-[#ffd279]"
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1">
            نصيحة أمان: تفاوض داخل المنصة، ولا تدفع مقدّماً خارجها.
          </p>
          <button
            type="button"
            onClick={() => setShowSafetyTip(false)}
            className="-my-2 -me-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-warning/15 hover:text-foreground"
            aria-label="إخفاء نصيحة الأمان"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        className="wa-wallpaper relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-contain touch-pan-y [touch-action:pan-y] [-webkit-overflow-scrolling:touch] [overflow-anchor:none] px-3 py-2 sm:px-[6%] md:px-[8%]"
        role="log"
        aria-relevant="additions"
        aria-label="سجل الرسائل"
      >
        {messagesLoading ? (
          <div className="flex justify-center py-8"><LoadingSpinner /></div>
        ) : messagesError && messages.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <AlertTriangle className="h-10 w-10 text-muted-foreground" />
            <p className="text-destructive">تعذّر تحميل الرسائل</p>
            <Button
              variant="outline"
              size="sm"
              disabled={messagesFetching}
              onClick={() => void refetchMessages()}
            >
              {messagesFetching ? <Spinner size="sm" /> : 'إعادة المحاولة'}
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <EmptyState
            className="py-8"
            title="ابدأ المحادثة"
            description="أرسل أول رسالة لبدء الحديث"
          />
        ) : (
          <>
            {hasMoreOlder && (
              <div className="flex min-h-9 justify-center pb-1">
                <div ref={topSentinelRef} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px" />
                <Button variant="ghost" size="sm" className="rounded-lg bg-[var(--wa-day-bg)] text-xs text-[var(--wa-day-fg)] shadow-sm hover:bg-[var(--wa-day-bg)]" disabled={fetchingOlder} onClick={handleLoadOlder}>
                  {fetchingOlder ? <Spinner size="sm" /> : olderPageError ? 'إعادة محاولة تحميل الرسائل الأقدم' : 'تحميل رسائل أقدم'}
                </Button>
              </div>
            )}
            {messages.map((message, index) => {
              const previousMessage = index > 0 ? messages[index - 1] : null;
              const showDay = !previousMessage || !sameCalendarDay(previousMessage.createdAt, message.createdAt);
              const tight = isTightFollowUp(previousMessage, message);
              return (
                <ChatMessageRow
                  key={message.id}
                  message={message}
                  showDay={showDay}
                  tight={tight}
                  isMine={message.senderId === user?.id}
                  conversationId={conversationId}
                  isRetrying={retryingQueueId === message.queueId}
                  retryBlocked={retryingQueueId !== null && retryingQueueId !== message.queueId}
                  markPending={pendingMarkMessageId === message.id}
                  onMarkMessage={handleMarkMessage}
                  onDeleteRequest={setConfirmDeleteMessageId}
                  onReplyRequest={handleReplyRequest}
                  onToggleReaction={handleToggleReaction}
                  onRetryQueued={handleRetryQueued}
                  onDiscardQueued={handleDiscardQueued}
                  onCancelQueued={handleCancelQueued}
                  onEditQueued={handleEditQueued}
                />
              );
            })}
          </>
        )}
        {showJumpToLatest && (
          <div className="pointer-events-none sticky bottom-2 z-10 mt-auto flex justify-end">
            <button
              type="button"
              className="pointer-events-auto relative flex h-11 w-11 items-center justify-center rounded-full bg-[var(--wa-in)] text-[var(--wa-meta)] shadow-lg ring-1 ring-black/5"
              onClick={() => {
                isNearBottomRef.current = true;
                setShowJumpToLatest(false);
                const container = scrollRef.current;
                if (container) container.scrollTop = container.scrollHeight;
              }}
              aria-label="الانتقال إلى أحدث الرسائل"
            >
              <ChevronDown className="h-6 w-6" />
              <span className="absolute -top-1 -end-1 h-3 w-3 rounded-full bg-[var(--wa-accent)] ring-2 ring-[var(--wa-in)]" aria-hidden />
            </button>
          </div>
        )}
      </div>

      <div className="native-chat-composer shrink-0">
        <MessageInput conversationId={conversationId} disabled={isBlocked} replyToMessage={replyMessage} onClearReply={() => setReplyMessage(null)} />
      </div>

      <ConfirmDialog
        open={confirmBlockOpen}
        onOpenChange={setConfirmBlockOpen}
        title={`حظر ${party.name}؟`}
        description="لن يتمكن هذا المستخدم من مراسلتك، ولن تتمكن من مراسلته حتى تلغي الحظر."
        confirmLabel="حظر"
        destructive
        isPending={togglingBlock}
        onConfirm={() =>
          toggleBlock(party.id, { onSuccess: () => setConfirmBlockOpen(false) })
        }
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteMessageId)}
        onOpenChange={(open) => !open && setConfirmDeleteMessageId(null)}
        title="حذف هذه الرسالة؟"
        description="سيظهر للطرف الآخر أن الرسالة محذوفة، ولا يمكن التراجع عن هذا الإجراء."
        confirmLabel="حذف"
        destructive
        isPending={deletingMessage}
        onConfirm={() => {
          if (!confirmDeleteMessageId) return;
          deleteMessage(confirmDeleteMessageId, {
            onSuccess: () => setConfirmDeleteMessageId(null),
          });
        }}
      />
    </div>
  );
}
