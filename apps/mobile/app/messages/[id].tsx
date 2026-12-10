import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import { secureRandomToken } from '@/lib/operation-id';

import { useAppTheme } from '@/theme/ThemeProvider';
import { denseListPerf } from '@/lib/listPerformance';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, TextInput, View } from 'react-native';
import { Spinner } from '@/components/ui';
import { confirmAlert } from '@/lib/confirm';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useLocalSearchParams } from 'expo-router';
import { goBack, pushOnce } from '@/lib/navigation';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { useIsOnline } from '@/lib/connectivity';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { ApiError } from '@/api/client';
import { deleteChatMessage, fetchConversation, fetchMessagesPage, fetchQuickReplies, setConversationFlags, setMessageMark, setMessageReaction, type ConversationItem, type QuickReply } from '@/features/messaging/messaging.api';
import { subscribeChatMediaOutboxSent, syncChatMediaOutbox } from '@/features/messaging/chat-media-outbox-sync';
import { createChatMediaOperationId, enqueueChatMedia, listChatMediaOutbox, discardFailedChatMessage, enqueueChatMessage, listChatMessagesForConversation, retryChatMessage, type ChatMediaKind } from '@/storage/outbox-manager';
import { subscribeChatOutboxSent, syncChatMessageOutbox } from '@/features/messaging/chat-message-outbox-sync';
import type { ChatLiveEvent } from '@/features/messaging/chat-live-stream';
import { useChatLiveStream } from '@/features/messaging/useChatLiveStream';
import { useChatMediaOutboxLifecycle } from '@/features/messaging/useChatMediaOutboxLifecycle';
import { clearCachedChatMessagesForConversation, markCachedChatMessageDeleted, markCachedChatMessagesRead, readCachedChatMessages, saveCachedChatMessages } from '@/storage/chat-message-cache';
import { discardChatMessagesForConversation } from '@/storage/chat-message-outbox';
import { discardChatMediaForConversation } from '@/storage/chat-media-outbox';

import ConversationMessageRow from '@/features/messaging/ConversationMessageRow';
import { Avatar } from '@/components/ui/Avatar';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { showToast } from '@/lib/toast';
import { normalizePhoneDigits } from '@/lib/normalize-phone';
import { formatRelativeTime } from '@/lib/date-format';
import { ActionSheet } from '@/components/ActionSheet';

import { type ScreenMessage, DEFAULT_QUICK_REPLIES, mergeFetchedMessages, replaceOptimisticMessage, createThemeStyles } from '@/features/messaging/conversation-screen-parts';

const tolerateWebStorageFailure = (error: unknown): never[] => {
  if (Platform.OS === 'web') return [];
  throw error;
};

type QueuedChatMessage = Awaited<ReturnType<typeof listChatMessagesForConversation>>[number];
const toQueuedScreenMessage = (item: QueuedChatMessage): ScreenMessage => ({ id: `pending-${item.operationId}`, conversationId: item.conversationId, senderId: item.ownerId, body: item.body, replyToMessageId: item.replyToMessageId, createdAt: new Date(item.createdAt).toISOString(), outboxAttempts: item.attempts, outboxLastError: item.lastError });

export default function ConversationScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ id: string }>(); const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const isOnline = useIsOnline();
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const lastEventIdRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const audioBusyRef = useRef(false);
  const readSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (readSyncTimer.current) { clearTimeout(readSyncTimer.current); readSyncTimer.current = null; } }, [id]);
  const getCurrentToken = useCallback(() => accessTokenRef.current, []);
  const getLastEventId = useCallback(() => lastEventIdRef.current, []);
  const setLastEventId = useCallback((value: string) => { lastEventIdRef.current = value; }, []);
  const audioPlayer = useAudioPlayer(null);
  const audioPlayerStatus = useAudioPlayerStatus(audioPlayer);
  const [playingAudioUrl, setPlayingAudioUrl] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<ScreenMessage | null>(null);
  const [replyingTo, setReplyingTo] = useState<ScreenMessage | null>(null);
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>([]);
  const [quickRepliesOpen, setQuickRepliesOpen] = useState(false); const [conversationActionsOpen, setConversationActionsOpen] = useState(false); const [composerActionsOpen, setComposerActionsOpen] = useState(false); const [savingConversationFlags, setSavingConversationFlags] = useState(false);
  useEffect(() => { lastEventIdRef.current = null; setReplyingTo(null); setDraft(''); }, [id]); const audioRecorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, directory: 'document' }); const sessionAbort = useRef(new AbortController()); const [conversation, setConversation] = useState<ConversationItem | null>(null); const [messages, setMessages] = useState<ScreenMessage[]>([]); const [draft, setDraft] = useState(''); const [searchOpen, setSearchOpen] = useState(false); const [messageSearch, setMessageSearch] = useState(''); const [uploadingImage, setUploadingImage] = useState(false); const [isRecordingAudio, setIsRecordingAudio] = useState(false); const [pendingMediaCount, setPendingMediaCount] = useState(0); const [loading, setLoading] = useState(true); const [sending, setSending] = useState(false); const [loadingOlder, setLoadingOlder] = useState(false); const [nextCursor, setNextCursor] = useState<string | null>(null); const olderRequest = useRef(false); const hasLoadedOlder = useRef(false); const activeConversationId = useRef(id); const hasRenderableMessages = useRef(false); const previousConnectivity = useRef<boolean | null>(null); const [error, setError] = useState<string | null>(null); const listRef = useRef<FlatList<ScreenMessage>>(null); const loadSequence = useRef(0); const initialScrollDone = useRef(false); const userScrolledAway = useRef(false);
  useEffect(() => {
    setQuickReplies([]);
    if (!accessToken) return;
    const controller = new AbortController();
    fetchQuickReplies(accessToken, controller.signal).then(setQuickReplies).catch(() => {
      if (!controller.signal.aborted) setQuickReplies([]);
    });
    return () => controller.abort();
  }, [accessToken]);

  const load = useCallback(async (showLoader = true) => {
    const currentToken = accessTokenRef.current;
    if (activeConversationId.current !== id) {
      activeConversationId.current = id;
      hasLoadedOlder.current = false;
      initialScrollDone.current = false;
      userScrolledAway.current = false;
      hasRenderableMessages.current = false;
      setMessages([]);
      setConversation(null);
      setNextCursor(null);
    }
    const sequence = ++loadSequence.current;
    if (!currentToken || !id) { setLoading(false); setError('المحادثة أو جلسة الدخول غير متاحة.'); return; }
    if (showLoader && !hasRenderableMessages.current) setLoading(true);
    setError(null);
    let hasLocalSnapshot = false;
    try {
      // Render the last visited history before waiting for a network round trip.
      // The cache is private and account-scoped; it is never used as authorization.
      // On web the encrypted DB is unavailable by design, so a local read failure must not
      // abort the network load. On native a local failure still surfaces (queued messages
      // must not silently disappear from view).
      const [cached, queued] = await Promise.all([
        user?.id ? readCachedChatMessages(user.id, id).catch(tolerateWebStorageFailure) : Promise.resolve([]),
        user?.id ? listChatMessagesForConversation(user.id, id).catch(tolerateWebStorageFailure) : Promise.resolve([]),
      ]);
      if (sequence !== loadSequence.current) return;
      const queuedMessages: ScreenMessage[] = queued.map(toQueuedScreenMessage);
      if (cached.length) {
        hasLocalSnapshot = true;
        hasRenderableMessages.current = true;
        setMessages((current) => mergeFetchedMessages(cached, [...current, ...queuedMessages]));
        setLoading(false);
      } else if (queuedMessages.length) {
        hasRenderableMessages.current = true;
        setMessages((current) => mergeFetchedMessages([], [...current, ...queuedMessages]));
        setLoading(false);
      }

      const [detailR, pageR] = await Promise.allSettled([fetchConversation(id, currentToken), fetchMessagesPage(id, currentToken)]);
      if (sequence === loadSequence.current) {
        const inaccessible = [detailR, pageR].some(result =>
          result.status === 'rejected' && result.reason instanceof ApiError && result.reason.status === 404,
        );
        if (inaccessible) {
          // Clear only the server-confirmed cache. Unsent outbox messages and
          // media are the user's only copy: a transient or mistaken 404 on a
          // *fetch* must not destroy them. If the conversation is truly gone,
          // the outbox sync drops them itself when the send attempt gets a 404.
          if (user?.id) {
            await clearCachedChatMessagesForConversation(user.id, id).catch(() => undefined);
          }
          hasRenderableMessages.current = false;
          setMessages([]);
          setConversation(null);
          setError('المحادثة غير متاحة أو تمت إزالتها من صندوق رسائلك.');
          return;
        }
        if (detailR.status === 'fulfilled') setConversation(detailR.value);
        if (pageR.status === 'fulfilled') {
          // Re-read the outbox instead of reusing the snapshot above: a queued
          // message sent while this fetch was in flight was already replaced by
          // its server row (subscribeChatOutboxSent), so merging the stale
          // pending-* entry would show the same message twice.
          const freshQueued = user?.id
            ? await listChatMessagesForConversation(user.id, id).catch(tolerateWebStorageFailure)
            : [];
          if (sequence !== loadSequence.current) return;
          hasRenderableMessages.current = true;
          setMessages((current) => mergeFetchedMessages(pageR.value.items, [...current, ...freshQueued.map(toQueuedScreenMessage)]));
          if (!hasLoadedOlder.current) setNextCursor(pageR.value.nextCursor);
          if (user?.id) void saveCachedChatMessages(user.id, id, pageR.value.items);
        }
        // Messages failed while the header loaded: with nothing to show, surface the error (and retry) instead of a fake empty conversation.
        if (pageR.status === 'rejected' && !hasLocalSnapshot && !hasRenderableMessages.current) throw pageR.reason;
        if (detailR.status === 'rejected' && pageR.status === 'rejected') {
          // Both failed — fall through to catch for consistent error handling
          throw detailR.reason;
        }
      }
    } catch (e) {
      if (sequence === loadSequence.current) {
        if (!hasLocalSnapshot && !hasRenderableMessages.current) setError(e instanceof Error ? e.message : 'تعذر تحميل الرسائل.');
        else setError(null);
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [id, user?.id]);
  const refreshLatestMessages = useCallback(async () => {
    const currentToken = accessTokenRef.current;
    if (!currentToken || !id) return;
    try {
      const page = await fetchMessagesPage(id, currentToken);
      if (activeConversationId.current !== id) return;
      setMessages((current) => mergeFetchedMessages(page.items, current));
      if (user?.id) void saveCachedChatMessages(user.id, id, page.items);
      if (!hasLoadedOlder.current) setNextCursor(page.nextCursor);
    } catch (error) {
      // A stale 404 from a conversation we already left must not touch the current one.
      if (activeConversationId.current !== id) return;
      if (error instanceof ApiError && error.status === 404) {
        // Same rule as load(): a fetch 404 clears the server-confirmed cache
        // but never the user's unsent outbox messages/media (their only copy).
        if (user?.id) void clearCachedChatMessagesForConversation(user.id, id).catch(() => undefined);
        hasRenderableMessages.current = false;
        setMessages([]);
        setConversation(null);
        setError('المحادثة غير متاحة أو تمت إزالتها من صندوق رسائلك.');
        goBack();
      }
      // Other network failures keep the private local snapshot usable offline.
    }
  }, [id, user?.id]);
  const handleLiveEvent = useCallback((event: ChatLiveEvent) => {
    if (event.type === 'resync') { void refreshLatestMessages(); return; }
    if (event.type === 'message:new' && event.conversationId === id && event.message &&
        typeof event.message.id === 'string' && typeof event.message.senderId === 'string' &&
        typeof event.message.createdAt === 'string' && Number.isFinite(Date.parse(event.message.createdAt))) {
      const incoming = { ...event.message, conversationId: id } as ScreenMessage;
      setMessages((current) => mergeFetchedMessages([incoming], current));
      if (user?.id) void saveCachedChatMessages(user.id, id, [incoming]);
      // The server marks inbound messages read only when the newest window is fetched. The screen is
      // focused while this stream runs, so re-fetch (debounced) to mark the new message read and
      // publish the receipt to the sender.
      if (incoming.senderId !== user?.id) {
        if (readSyncTimer.current) clearTimeout(readSyncTimer.current);
        readSyncTimer.current = setTimeout(() => { readSyncTimer.current = null; void refreshLatestMessages(); }, 400);
      }
      return;
    }
    if (event.type === 'message:deleted' && event.conversationId === id && event.messageId) {
      const deletedAt = event.deletedAt || new Date().toISOString();
      setMessages((current) => current.map((message) => {
        if (message.id === event.messageId) {
          return { ...message, body: '', imageUrl: null, audioUrl: null, fileUrl: null, fileName: null, fileMimeType: null, fileSize: null, reactions: [], deletedAt };
        }
        if (message.replyToMessageId === event.messageId && message.replyToMessage) {
          return { ...message, replyToMessage: { ...message.replyToMessage, body: '', deletedAt } };
        }
        return message;
      }));
      if (user?.id) void markCachedChatMessageDeleted(user.id, id, event.messageId, deletedAt);
    }
    if (event.type === 'message:reaction' && event.conversationId === id && event.messageId && event.emoji) {
      setMessages(current => current.map(message => {
        if (message.id !== event.messageId) return message;
        const reactions = (message.reactions ?? []).filter(item => item.emoji !== event.emoji);
        if (event.count > 0) reactions.push({ emoji: event.emoji, count: event.count, reactedByMe: event.reactedByMe });
        return { ...message, reactions };
      }));
      return;
    }
    if (event.type === 'message:read' && event.conversationId === id && Array.isArray(event.messageIds)) {
      const messageIds = event.messageIds;
      const readAt = event.readAt || new Date().toISOString();
      const readSet = new Set(messageIds);
      setMessages(current => current.map(message => readSet.has(message.id) ? { ...message, readAt } : message));
      if (user?.id) void markCachedChatMessagesRead(user.id, id, messageIds, readAt);
    }
    if (event.type === 'conversation:updated' && event.conversationId === id) {
      if (event.action === 'deleted') {
        // The delete is per-user: leave this screen and purge the account-scoped
        // snapshot so an offline revisit cannot resurrect a hidden conversation.
        if (user?.id) {
          void Promise.all([
            clearCachedChatMessagesForConversation(user.id, id),
            discardChatMessagesForConversation(user.id, id),
            discardChatMediaForConversation(user.id, id),
          ]).catch(() => undefined);
        }
        goBack();
      }
    }
  }, [id, refreshLatestMessages, user?.id]);
  useEffect(() => { const controller = new AbortController(); sessionAbort.current = controller; return () => controller.abort(); }, [accessToken, user?.id]);
  useEffect(() => subscribeChatOutboxSent((operationId, sent) => { setMessages((current) => replaceOptimisticMessage(current, `pending-${operationId}`, sent)); if (user?.id && sent.conversationId) void saveCachedChatMessages(user.id, sent.conversationId, [sent]); }), [user?.id]);
  useChatLiveStream({
    id,
    userId: user?.id,
    getToken: getCurrentToken,
    getLastEventId,
    setLastEventId,
    load,
    refreshLatestMessages,
    onEvent: handleLiveEvent,
  });
  useEffect(() => { hasRenderableMessages.current = messages.length > 0; }, [messages.length]);
  useEffect(() => { if (previousConnectivity.current === false && isOnline) void load(false); previousConnectivity.current = isOnline; }, [isOnline, load]);
  const refreshMediaOutbox = useCallback(async () => { if (!user?.id) { setPendingMediaCount(0); return; } const items = await listChatMediaOutbox(user.id); setPendingMediaCount(items.length); }, [user?.id]);
  useEffect(() => subscribeChatMediaOutboxSent((item) => { if (item.conversationId !== id) return; setMessages(current => mergeFetchedMessages([item.message], current)); void refreshMediaOutbox(); }), [id, refreshMediaOutbox]);
  const flushMediaOutbox = useCallback(async () => { if (!accessToken || !user?.id) return; if (!isOnline) { await refreshMediaOutbox(); return; } try { const result = await syncChatMediaOutbox({ isOnline: true, token: accessToken, csrfToken, ownerId: user.id, signal: sessionAbort.current.signal }); setPendingMediaCount(result.pending); } catch { await refreshMediaOutbox(); } }, [accessToken, csrfToken, isOnline, refreshMediaOutbox, user?.id]);
  useChatMediaOutboxLifecycle(refreshMediaOutbox, flushMediaOutbox);
  const playChatAudio = useCallback((url: string) => {
    if (!isAllowedMediaUrl(url)) {
      showToast('رابط مرفق غير موثوق', 'لا يمكن تشغيل ملف من مصدر غير مسموح.', 'warning');
      return;
    }
    try {
      if (playingAudioUrl === url) {
        if (audioPlayerStatus.playing) audioPlayer.pause();
        else audioPlayer.play();
      } else {
        audioPlayer.replace(url);
        setPlayingAudioUrl(url);
        audioPlayer.play();
      }
    } catch {
      setPlayingAudioUrl(null);
      showToast('تعذر تشغيل الرسالة الصوتية', 'تحقق من الاتصال وصيغة الملف ثم حاول مرة أخرى.', 'error');
    }
  }, [audioPlayer, audioPlayerStatus.playing, playingAudioUrl]);
  useEffect(() => {
    if (audioPlayerStatus.didJustFinish) setPlayingAudioUrl(null);
    if (audioPlayerStatus.error) {
      setPlayingAudioUrl(null);
      showToast('تعذر تشغيل الرسالة الصوتية', audioPlayerStatus.error, 'error');
    }
  }, [audioPlayerStatus.didJustFinish, audioPlayerStatus.error]);
  const lastMessageIdRef = useRef<string | null>(null);
  useEffect(() => {
    const last = messages[messages.length - 1];
    const lastId = last?.id ?? null;
    if (!lastId || lastId === lastMessageIdRef.current) return;
    lastMessageIdRef.current = lastId;
    // Do not scroll while prepending history or when the user is reading older rows.
    if (loadingOlder || (initialScrollDone.current && userScrolledAway.current)) return;
    // Wait for React Native to commit both the message rows and their measured
    // heights; one frame can still target the previous content size on Android.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (loadingOlder || userScrolledAway.current) return;
      listRef.current?.scrollToEnd({ animated: false });
      initialScrollDone.current = true;
    }));
  }, [messages, loadingOlder]);
  const loadOlder = useCallback(async () => { if (!accessToken || !id || !nextCursor || olderRequest.current || loading || loadingOlder) return; olderRequest.current = true; setLoadingOlder(true); try { const page = await fetchMessagesPage(id, accessToken, nextCursor); if (activeConversationId.current !== id) return; setMessages((current) => mergeFetchedMessages([...page.items, ...current], [])); if (user?.id) void saveCachedChatMessages(user.id, id, page.items); hasLoadedOlder.current = true; setNextCursor(page.nextCursor); } catch (e) { showToast('تعذر تحميل الرسائل الأقدم', e instanceof Error ? e.message : 'تحقق من الاتصال وحاول مرة أخرى.', 'error'); } finally { olderRequest.current = false; setLoadingOlder(false); } }, [accessToken, id, nextCursor, loading, loadingOlder, user?.id]);
  const submit = async () => {
    const body = draft.trim();
    if (!body || sending || sendingRef.current || !accessToken || !id || !user?.id) return;
    // Claim synchronously: `sending` state is stale inside a same-tick double tap.
    sendingRef.current = true;
    setSending(true);
    setDraft('');
    // The user's own message must scroll into view even if they had scrolled up.
    userScrolledAway.current = false;
    const operationId = `message:${Date.now()}:${secureRandomToken(8)}`;
    const tempId = `pending-${operationId}`;
    let persisted = false;
    try {
      // Persist before any network request so a process death or lost response
      // cannot erase the user's message or change its idempotency key.
      const replyTarget = replyingTo;
      const queued = await enqueueChatMessage({ ownerId: user.id, conversationId: id, body, replyToMessageId: replyTarget?.id ?? null, operationId });
      persisted = true;
      setReplyingTo(null);
      const optimistic: ScreenMessage = { id: `pending-${queued.operationId}`, conversationId: id, senderId: user.id, body: queued.body, replyToMessageId: queued.replyToMessageId, replyToMessage: replyTarget ? { id: replyTarget.id, senderId: replyTarget.senderId, body: replyTarget.body ?? '', deletedAt: replyTarget.deletedAt ?? null, createdAt: replyTarget.createdAt } : null, createdAt: new Date(queued.createdAt).toISOString(), outboxAttempts: queued.attempts, outboxLastError: queued.lastError };
      setMessages((current) => current.some((message) => message.id === optimistic.id) ? current : [...current, optimistic]);
      if (!isOnline) {
        showToast('حُفظت الرسالة', 'لا يوجد اتصال حاليًا. حُفظت الرسالة على هذا الجهاز وستُرسل عند عودة الاتصال.', 'success');
      } else {
        const result = await syncChatMessageOutbox({ isOnline: true, token: accessToken, csrfToken, ownerId: user.id, signal: sessionAbort.current.signal });
        if (!result.sent.some((item) => item.operationId === operationId)) {
          showToast('الرسالة بانتظار المزامنة', 'حُفظت الرسالة على هذا الجهاز، لكن تعذّر تأكيد إرسالها. سيُعاد المحاولة تلقائيًا عند توفر الاتصال.', 'success');
        }
      }
    } catch (e) {
      if (!persisted) {
        setMessages((current) => current.filter((message) => message.id !== tempId));
        // Only restore the failed body if the user hasn't typed something new
        // in the meantime. Overwriting their new draft would silently lose it.
        setDraft((current) => current || body);
        showToast('تعذر حفظ الرسالة', e instanceof Error ? e.message : 'لم تُحفظ الرسالة محليًا. حاول مرة أخرى.', 'error');
      } else {
        showToast('الرسالة محفوظة محليًا', 'تعذرت المزامنة الآن، لكن الرسالة بقيت في الطابور وستُعاد المحاولة عند توفر الاتصال.', 'error');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  const retryFailedMessage = useCallback(async (message: ScreenMessage) => {
    if (!user?.id || !accessToken || !message.id.startsWith('pending-')) return;
    const operationId = message.id.slice('pending-'.length);
    try {
      const reset = await retryChatMessage(operationId, user.id);
      if (!reset) return;
      setMessages((current) => current.map((item) => item.id === message.id ? { ...item, outboxAttempts: 0, outboxLastError: null } : item));
      if (isOnline) {
        const result = await syncChatMessageOutbox({ isOnline: true, token: accessToken, csrfToken, ownerId: user.id, signal: sessionAbort.current.signal });
        if (!result.sent.some((item) => item.operationId === operationId)) {
          showToast('تعذرت إعادة الإرسال', 'أُعيدت الرسالة إلى الطابور وستُحاول المزامنة تلقائيًا.', 'error');
        }
      } else {
        showToast('تمت جدولة الرسالة', 'لا يوجد اتصال حاليًا. ستُرسل عند عودة الاتصال.', 'success');
      }
    } catch (e) {
      showToast('تعذرت إعادة المحاولة', e instanceof Error ? e.message : 'حاول مرة أخرى لاحقًا.', 'error');
    }
  }, [accessToken, csrfToken, isOnline, user?.id]);
  const confirmDiscardFailedMessage = useCallback((message: ScreenMessage) => {
    if (!user?.id || !message.id.startsWith('pending-')) return;
    const operationId = message.id.slice('pending-'.length);
    confirmAlert('حذف الرسالة غير المرسلة؟', 'سيُحذف النص المحفوظ محليًا ولن يُرسل.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'حذف', style: 'destructive', onPress: () => {
        void discardFailedChatMessage(operationId, user.id).then((removed) => {
          if (removed) setMessages((current) => current.filter((item) => item.id !== message.id));
        }).catch(() => showToast('تعذر الحذف', 'لم تُحذف الرسالة. حاول مرة أخرى.', 'error'));
      } },
    ]);
  }, [user?.id]);
  const queueAndTryMedia = useCallback(async (kind: ChatMediaKind, asset: { uri: string; fileName: string; mimeType: string }) => {
    if (!accessToken || !id || !user?.id) return;
    const queued = await enqueueChatMedia({ ownerId: user.id, conversationId: id, kind, ...asset, replyToMessageId: replyingTo?.id ?? null, operationId: createChatMediaOperationId(kind) });
    setReplyingTo(null);
    setPendingMediaCount(current => current + 1);
    await flushMediaOutbox();
    const remaining = await listChatMediaOutbox(user.id);
    setPendingMediaCount(remaining.length);
    if (remaining.some(item => item.operationId === queued.operationId)) showToast('حُفظ المرفق للإرسال', 'حُفظ المرفق داخل التطبيق، وستتم إعادة المحاولة عند توفر الاتصال.', 'success');
  }, [accessToken, flushMediaOutbox, id, replyingTo?.id, user?.id]);
  const chooseAndSendImage = useCallback(async () => {
    if (!accessToken || !id || !user?.id || uploadingImage) return;
    setUploadingImage(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) throw new Error('اسمح للتطبيق بالوصول إلى الصور لإرسال مرفق.');
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, quality: getMobileImagePickerQuality() });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (typeof asset.fileSize === 'number' && asset.fileSize > 5 * 1024 * 1024) throw new Error('حجم الصورة يتجاوز 5 ميغابايت. اختر صورة أصغر.');
      const sourceName = (asset.fileName || asset.uri.split('?')[0].split('/').pop() || 'image.jpg').toLowerCase();
      const ext = sourceName.match(/\.(jpe?g|png|webp)$/)?.[1];
      const declared = (asset.mimeType || '').toLowerCase();
      const mime = declared === 'image/jpg' ? 'image/jpeg' : declared || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext ? 'image/jpeg' : '');
      if (!['image/jpeg','image/png','image/webp'].includes(mime)) throw new Error('الصيغ المدعومة هي JPEG وPNG وWebP.');
      const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      await queueAndTryMedia('image', { uri: asset.uri, fileName: /\.(jpe?g|png|webp)$/i.test(asset.fileName || '') ? asset.fileName! : `chat-${Date.now()}.${extension}`, mimeType: mime });
    } catch (e) { showToast('تعذر تجهيز الصورة', e instanceof Error ? e.message : 'تحقق من المساحة والاتصال وحاول مرة أخرى.', 'error'); }
    finally { setUploadingImage(false); }
  }, [accessToken, id, queueAndTryMedia, uploadingImage, user?.id]);
  const chooseAndSendFile = useCallback(async () => {
    if (!accessToken || !id || !user?.id || uploadingImage) return;
    setUploadingImage(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: ['application/pdf','text/plain','text/csv','application/json','application/zip','application/x-zip-compressed','application/x-7z-compressed','application/vnd.rar','application/x-rar-compressed','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint'] });
      if (result.canceled || !result.assets[0]) return;
      const file = result.assets[0];
      if (!file.size || file.size > 15 * 1024 * 1024) throw new Error('حجم الملف يجب ألا يتجاوز 15 ميغابايت.');
      const allowedTypes = new Set(['application/pdf','text/plain','text/csv','application/json','application/zip','application/x-zip-compressed','application/x-7z-compressed','application/vnd.rar','application/x-rar-compressed','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint']);
      if (!file.mimeType || !allowedTypes.has(file.mimeType)) throw new Error('نوع الملف غير مدعوم. اختر PDF أو نصًا أو جدولًا أو مستند Office أو أرشيفًا مدعومًا.');
      await queueAndTryMedia('file', { uri: file.uri, fileName: file.name, mimeType: file.mimeType });
    } catch (e) { showToast('تعذر تجهيز الملف', e instanceof Error ? e.message : 'اختر ملفًا مدعومًا وحاول مرة أخرى.', 'error'); }
    finally { setUploadingImage(false); }
  }, [accessToken, id, queueAndTryMedia, uploadingImage, user?.id]);
  const toggleAudioRecording = useCallback(async () => {
    if (!accessToken || !id || !user?.id || uploadingImage) return;
    // Claim synchronously: two taps in the same tick would otherwise both stop (and both upload) one recording.
    if (audioBusyRef.current) return;
    audioBusyRef.current = true;
    try {
      if (!isRecordingAudio) {
        try {
          const permission = await AudioModule.requestRecordingPermissionsAsync();
          if (!permission.granted) throw new Error('اسمح باستخدام الميكروفون لتسجيل رسالة صوتية.');
          await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
          await audioRecorder.prepareToRecordAsync();
          audioRecorder.record({ forDuration: 60 });
          setIsRecordingAudio(true);
        } catch (e) { showToast('تعذر بدء التسجيل', e instanceof Error ? e.message : 'تحقق من إذن الميكروفون.', 'error'); }
        return;
      }
      setIsRecordingAudio(false);
      // Block pickers and a second recording while this one is stopped, checked and uploaded.
      setUploadingImage(true);
      try {
        await audioRecorder.stop();
        const uri = audioRecorder.uri;
        if (!uri) throw new Error('لم يتم حفظ التسجيل الصوتي.');
        const info = await (await import('expo-file-system/legacy')).getInfoAsync(uri);
        if (!info.exists || !info.size || info.size > 8 * 1024 * 1024) throw new Error('حجم التسجيل الصوتي يجب ألا يتجاوز 8 ميغابايت.');
        await queueAndTryMedia('audio', { uri, fileName: `voice-${Date.now()}.m4a`, mimeType: 'audio/mp4' });
      } catch (e) { showToast('تعذر إرسال التسجيل', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error'); }
      finally { setUploadingImage(false); }
    } finally {
      audioBusyRef.current = false;
    }
  }, [accessToken, audioRecorder, id, isRecordingAudio, queueAndTryMedia, uploadingImage, user?.id]);
  const toggleMessageMark = useCallback((message: ScreenMessage, kind: 'pin' | 'star') => {
    if (!accessToken || !id || message.id.startsWith('pending-') || message.deletedAt) return;
    const active = kind === 'pin' ? Boolean(message.isPinned) : Boolean(message.isStarredByMe);
    void setMessageMark(id, message.id, kind, !active, accessToken, csrfToken)
      .then(() => setMessages((current) => current.map((row) => row.id === message.id
        ? { ...row, ...(kind === 'pin' ? { isPinned: !active } : { isStarredByMe: !active }) }
        : row)))
      .catch((e) => showToast('تعذر تحديث الرسالة', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error'));
  }, [accessToken, csrfToken, id]);
  const toggleMessageReaction = useCallback(async (message: ScreenMessage, emoji: string, active: boolean) => {
    if (!accessToken || !id || message.id.startsWith('pending-') || message.deletedAt) return;
    try {
      await setMessageReaction(id, message.id, emoji, active, accessToken, csrfToken);
      setMessages((current) => current.map((row) => {
        if (row.id !== message.id) return row;
        const reactions = [...(row.reactions ?? [])];
        const index = reactions.findIndex((reaction) => reaction.emoji === emoji);
        if (active) {
          if (index >= 0) reactions[index] = { ...reactions[index], count: reactions[index].count + (reactions[index].reactedByMe ? 0 : 1), reactedByMe: true };
          else reactions.push({ emoji, count: 1, reactedByMe: true });
        } else if (index >= 0) {
          const count = Math.max(0, reactions[index].count - (reactions[index].reactedByMe ? 1 : 0));
          if (count === 0) reactions.splice(index, 1);
          else reactions[index] = { ...reactions[index], count, reactedByMe: false };
        }
        return { ...row, reactions };
      }));
    } catch (error) {
      showToast('تعذر تحديث التفاعل', error instanceof Error ? error.message : 'حاول مرة أخرى.', 'error');
    }
  }, [accessToken, csrfToken, id]);

  // Stable reference so memoized message rows are not re-rendered on every list render.
  const handleToggleReaction = useCallback((message: ScreenMessage, emoji: string, active: boolean) => {
    void toggleMessageReaction(message, emoji, active);
  }, [toggleMessageReaction]);

  const confirmDeleteOwnMessage = useCallback((message: ScreenMessage) => {
    if (!accessToken || !id || message.senderId !== user?.id) return;
    confirmAlert('حذف الرسالة؟', 'سيتم حذف محتوى الرسالة من المحادثة.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'حذف', style: 'destructive', onPress: () => {
        void deleteChatMessage(id, message.id, accessToken, csrfToken).then(() => {
          const deletedAt = new Date().toISOString();
          setMessages((current) => current.map((row) => row.id === message.id
            ? { ...row, body: '', imageUrl: null, audioUrl: null, fileUrl: null, deletedAt }
            : row));
          if (user?.id) void markCachedChatMessageDeleted(user.id, id, message.id, deletedAt);
        }).catch((e) => showToast('تعذر حذف الرسالة', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error'));
      } },
    ]);
  }, [accessToken, csrfToken, id, user?.id]);
  const performMessageAction = useCallback((message: ScreenMessage) => {
    if (!accessToken || !id || message.id.startsWith('pending-') || message.deletedAt) return;
    setActionMessage(message);
  }, [accessToken, id]);
  // Match Arabic-Indic/Persian digits too: users type ٠٥٩٩ while message
  // bodies usually store Latin digits (normalizePhoneDigits converts digits
  // only, leaving the rest of the text untouched).
  const normalizedSearch = normalizePhoneDigits(messageSearch.trim()).toLocaleLowerCase();
  const updateConversationFlags = useCallback(async (flags: { pinned?: boolean; archived?: boolean; mutedUntil?: string | null }) => {
    const token = accessTokenRef.current;
    if (!token || !id || savingConversationFlags) return;
    setSavingConversationFlags(true);
    try {
      await setConversationFlags(id, flags, token, csrfToken);
      const changedAt = new Date().toISOString();
      setConversation(previous => previous ? {
        ...previous,
        mySettings: {
          ...(previous.mySettings ?? {}),
          ...(flags.pinned !== undefined ? { pinnedAt: flags.pinned ? changedAt : null } : {}),
          ...(flags.archived !== undefined ? { archivedAt: flags.archived ? changedAt : null } : {}),
          ...(flags.mutedUntil !== undefined ? { mutedUntil: flags.mutedUntil } : {}),
        },
      } : previous);
      showToast('تم تحديث المحادثة', 'تم حفظ إعدادات المحادثة.', 'success');
    } catch (error) {
      showToast('تعذر تحديث المحادثة', error instanceof Error ? error.message : 'حاول مرة أخرى.', 'error');
    } finally {
      setSavingConversationFlags(false);
    }
  }, [id, csrfToken, savingConversationFlags]);
  const visibleMessages = searchOpen && normalizedSearch ? messages.filter(message => normalizePhoneDigits(message.body || '').toLocaleLowerCase().includes(normalizedSearch)) : messages;
  const other = conversation && user ? (conversation.buyerId === user.id ? conversation.seller : conversation.buyer) : null;
  const contextTitle = conversation?.context?.title || conversation?.ad?.title || conversation?.serviceRequest?.listing?.title;
  const mutedUntil = conversation?.mySettings?.mutedUntil;
  const isMuted = Boolean(mutedUntil && Date.parse(mutedUntil) > Date.now());
  const otherPresence = conversation?.otherPartyPresence;
  const presenceLabel = otherPresence?.online
    ? 'متصل الآن'
    : otherPresence?.lastSeenAt
      ? `آخر ظهور ${formatRelativeTime(otherPresence.lastSeenAt)}`
      : otherPresence
        ? 'غير متصل'
        : '';
  return <ScreenFrame><KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ActionSheet
      visible={conversationActionsOpen}
      title="خيارات المحادثة"
      description="إدارة المحادثة أو الانتقال إلى ملف الطرف الآخر."
      onClose={() => setConversationActionsOpen(false)}
      options={[
        ...(other?.id ? [{ key: 'profile', label: 'عرض الملف الشخصي', onPress: () => pushOnce({ pathname: '/profile/[id]', params: { id: other.id } }) }] : []),
        { key: 'pin', label: conversation?.mySettings?.pinnedAt ? 'إلغاء تثبيت المحادثة' : 'تثبيت المحادثة', onPress: () => void updateConversationFlags({ pinned: !conversation?.mySettings?.pinnedAt }) },
        { key: 'archive', label: conversation?.mySettings?.archivedAt ? 'إلغاء أرشفة المحادثة' : 'أرشفة المحادثة', onPress: () => void updateConversationFlags({ archived: !conversation?.mySettings?.archivedAt }) },
        { key: 'mute', label: isMuted ? 'تشغيل إشعارات المحادثة' : 'كتم المحادثة لمدة 8 ساعات', onPress: () => void updateConversationFlags({ mutedUntil: isMuted ? null : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() }) },
      ]}
    />
    <ActionSheet
      visible={composerActionsOpen}
      title="إضافة إلى المحادثة"
      description="اختر نوع المرفق. سيُحفظ للإرسال عند انقطاع الاتصال."
      onClose={() => setComposerActionsOpen(false)}
      options={[
        { key: 'image', label: 'إرسال صورة', onPress: () => void chooseAndSendImage() },
        { key: 'file', label: 'إرسال ملف', onPress: () => void chooseAndSendFile() },
        { key: 'audio', label: isRecordingAudio ? 'إيقاف التسجيل الصوتي وإرساله' : 'تسجيل رسالة صوتية', onPress: () => void toggleAudioRecording() },
      ]}
    />
    <ActionSheet
      visible={quickRepliesOpen}
      title="الردود السريعة"
      description="اختر ردًا محفوظًا لإضافته إلى محرر الرسالة."
      onClose={() => setQuickRepliesOpen(false)}
      options={(quickReplies.length ? quickReplies : DEFAULT_QUICK_REPLIES).map((item) => ({ key: item.id, label: item.title, onPress: () => setDraft(current => current ? `${current} ${item.body}` : item.body) }))}
    />
    <ActionSheet
      visible={Boolean(actionMessage)}
      title="خيارات الرسالة"
      description="اختر إجراءً لإدارة الرسالة."
      onClose={() => setActionMessage(null)}
      options={actionMessage ? [
        ...(!actionMessage.deletedAt && !actionMessage.id.startsWith('pending-') ? [
          { key: 'reply', label: 'الرد على هذه الرسالة', onPress: () => setReplyingTo(actionMessage) },
          ...(['👍', '❤️', '😂', '😮', '😢', '🙏'] as const).map((emoji) => ({ key: `reaction-${emoji}`, label: `${emoji} ${actionMessage.reactions?.some((reaction) => reaction.emoji === emoji && reaction.reactedByMe) ? 'إزالة التفاعل' : 'تفاعل'}`, onPress: () => void toggleMessageReaction(actionMessage, emoji, !actionMessage.reactions?.some((reaction) => reaction.emoji === emoji && reaction.reactedByMe)) })),
          { key: 'pin', label: actionMessage.isPinned ? 'إلغاء التثبيت' : 'تثبيت', onPress: () => toggleMessageMark(actionMessage, 'pin') },
          { key: 'star', label: actionMessage.isStarredByMe ? 'إزالة من المفضلة' : 'إضافة للمفضلة', onPress: () => toggleMessageMark(actionMessage, 'star') },
        ] : []),
        ...(actionMessage.senderId === user?.id && !actionMessage.deletedAt && !actionMessage.id.startsWith('pending-') ? [{ key: 'delete', label: 'حذف الرسالة', tone: 'danger' as const, onPress: () => confirmDeleteOwnMessage(actionMessage) }] : []),
      ] : []}
    />
    <View style={styles.header}>
      <Pressable
        onPress={() => goBack()}
        accessibilityRole="button"
        accessibilityLabel="رجوع"
        style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
      >
        <Text style={styles.link}>رجوع</Text>
      </Pressable>
      <Pressable
        onPress={() => other?.id && pushOnce({ pathname: '/profile/[id]', params: { id: other.id } })}
        accessibilityRole="button"
        accessibilityLabel={`عرض الملف الشخصي لـ ${other?.name || 'الطرف الآخر'}`}
        style={({ pressed }) => [styles.headerCenter, pressed && styles.pressed]}
      >
        <Avatar uri={other?.avatarUrl} name={other?.name} size="sm" />
        <View style={styles.headerText}>
          <Text numberOfLines={1} style={styles.heading}>{other?.name || 'المحادثة'}</Text>
          {other && presenceLabel ? <Text numberOfLines={1} style={[styles.presence, otherPresence?.online && { color: colors.success }]}>{presenceLabel}</Text> : null}
          {contextTitle ? <Text numberOfLines={1} style={styles.context}>{`بخصوص: ${contextTitle}`}</Text> : null}
        </View>
      </Pressable>
      <Pressable
        onPress={() => setConversationActionsOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="خيارات المحادثة"
        accessibilityState={{ disabled: savingConversationFlags }}
        disabled={savingConversationFlags}
        style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
      >
        <Text style={styles.link}>خيارات</Text>
      </Pressable>
      <Pressable
        onPress={() => setSearchOpen(value => !value)}
        accessibilityRole="button"
        accessibilityLabel={searchOpen ? 'إغلاق البحث' : 'بحث في الرسائل'}
        style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
      >
        <Text style={styles.link}>{searchOpen ? 'إغلاق' : 'بحث'}</Text>
      </Pressable>
    </View>
    {searchOpen ? <View style={styles.searchBar}><TextInput allowFontScaling maxFontSizeMultiplier={1.3} accessibilityLabel="البحث في الرسائل المحمّلة" value={messageSearch} onChangeText={setMessageSearch} placeholder="ابحث في الرسائل المحمّلة…" placeholderTextColor={colors.muted} style={styles.searchInput} textAlign="right"/><Text style={styles.searchCount}>{normalizedSearch ? `${visibleMessages.length} نتيجة` : 'بحث محلي دون طلبات إضافية'}</Text></View> : null}
    {loading ? <View style={styles.center}><Spinner size="large" color={colors.brand}/><Text style={styles.muted}>جاري تحميل الرسائل…</Text></View> : error ? <View style={styles.center}><Text style={styles.title}>تعذر فتح المحادثة</Text><Text style={styles.muted}>{error}</Text><Pressable accessibilityRole="button" style={styles.primary} onPress={() => void load()}><Text style={styles.primaryText}>إعادة المحاولة</Text></Pressable></View> : <>
      <FlatList {...denseListPerf} ref={listRef} data={visibleMessages} keyExtractor={(item) => item.id} contentContainerStyle={styles.messages} keyboardShouldPersistTaps="handled" maintainVisibleContentPosition={{ minIndexForVisible: 0 }} onContentSizeChange={() => { if (!initialScrollDone.current && messages.length > 0) requestAnimationFrame(() => requestAnimationFrame(() => { if (initialScrollDone.current || loadingOlder || userScrolledAway.current) return; listRef.current?.scrollToEnd({ animated: false }); initialScrollDone.current = true; })); }} onScroll={(event) => { const offset = event.nativeEvent.contentOffset.y; const distanceFromBottom = event.nativeEvent.contentSize.height - event.nativeEvent.layoutMeasurement.height - offset; userScrolledAway.current = distanceFromBottom > 120; if (offset <= 40) void loadOlder(); }} scrollEventThrottle={250} ListHeaderComponent={loadingOlder ? <Spinner size="small" color={colors.brand} /> : nextCursor ? <Text style={styles.olderHint}>اسحب إلى الأعلى لتحميل الرسائل الأقدم</Text> : undefined} ListEmptyComponent={<Text style={styles.muted}>لا توجد رسائل بعد. ابدأ المحادثة برسالة واضحة.</Text>} renderItem={({ item }) => (
        <ConversationMessageRow
          message={item}
          isMine={item.senderId === user?.id}
          onLongPress={performMessageAction}
          onRetry={retryFailedMessage}
          onDiscard={confirmDiscardFailedMessage}
          onPlayAudio={playChatAudio}
          onToggleReaction={handleToggleReaction}
          playingAudioUrl={playingAudioUrl}
          audioBuffering={audioPlayerStatus.isBuffering}
          audioPlaying={playingAudioUrl === item.audioUrl && audioPlayerStatus.playing}
          audioCurrentTime={playingAudioUrl === item.audioUrl ? audioPlayerStatus.currentTime : 0}
          audioDuration={playingAudioUrl === item.audioUrl ? audioPlayerStatus.duration : 0}
        />
      )} />
      <>{pendingMediaCount > 0 ? <Text style={styles.pendingMedia}>مرفقات محفوظة للإرسال: {pendingMediaCount}</Text> : null}{isRecordingAudio ? <View style={styles.recordingBanner} accessibilityLiveRegion="polite"><Text style={styles.recordingBannerText}>جارٍ تسجيل رسالة صوتية… اضغط زر الإيقاف للإرسال</Text><View style={styles.recordingDot}/></View> : null}{replyingTo ? <View style={styles.replyingBanner}><View style={styles.replyingText}><Text style={styles.replyingTitle}>الرد على رسالة</Text><Text numberOfLines={1} style={styles.replyingBody}>{replyingTo.deletedAt ? 'رسالة محذوفة' : replyingTo.body || 'رسالة أو مرفق'}</Text></View><Pressable accessibilityRole="button" accessibilityLabel="إلغاء الرد" onPress={() => setReplyingTo(null)} style={styles.replyingClose}><Text style={styles.replyingCloseText}>×</Text></Pressable></View> : null}<View style={styles.composer}><Pressable accessibilityRole="button" accessibilityLabel={isRecordingAudio ? 'إيقاف التسجيل الصوتي وإرساله' : 'إضافة صورة أو ملف أو تسجيل صوتي'} disabled={!accessToken || uploadingImage} onPress={() => isRecordingAudio ? void toggleAudioRecording() : setComposerActionsOpen(true)} style={[styles.attach, isRecordingAudio && styles.recording, uploadingImage && styles.disabled]}><Text style={[styles.attachText, isRecordingAudio && styles.recordingGlyph]}>{uploadingImage ? '…' : isRecordingAudio ? '■' : '＋'}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="الردود السريعة" onPress={() => setQuickRepliesOpen(true)} style={styles.quickReplyButton}><Text style={styles.quickReplyText}>رد</Text></Pressable><TextInput allowFontScaling maxFontSizeMultiplier={1.3} value={draft} onChangeText={setDraft} placeholder="اكتب رسالتك…" placeholderTextColor={colors.muted} multiline maxLength={2000} textAlign="right" style={styles.input} accessibilityLabel="نص الرسالة"/><Pressable accessibilityRole="button" accessibilityLabel="إرسال الرسالة" disabled={!draft.trim() || sending} onPress={() => void submit()} style={[styles.send, (!draft.trim() || sending) && styles.disabled]}><Text style={styles.sendText}>{sending ? '…' : 'إرسال'}</Text></Pressable></View></>
    </>}
  </KeyboardAvoidingView></ScreenFrame>;
}
