'use client';
import { useEffect, useRef, useState, type FormEvent, type ChangeEvent } from 'react';
import { Send, Ban, ImagePlus, X, Mic, Paperclip, WifiOff, Trash2, FileText, Zap } from 'lucide-react';
import { useSendMessage } from '@/hooks/mutations/useConversationMutations';
import { parseApiError } from '@/lib/errorParser';
import { newOfflineOperationId } from '@/lib/offlineOperationId';
import { sendConversationMessage } from '@/lib/sendConversationMessage';
import { compressImageForPublish } from '@/lib/imageOffline';
import {
  saveMessageDraft,
  clearMessageDraft,
} from '@/lib/messageUtils';
import { queryKeys } from '@/lib/queryKeys';
import { isNewestConversationMessagesQueryKey } from '@/lib/conversationMessageCache';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RecordingTimer } from './RecordingTimer';
import { MessageBodyEditor, type MessageBodyEditorHandle } from './MessageBodyEditor';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { hapticMessageSent, hapticMessageError } from '@/lib/capacitor/nativeHaptics';
import type { Message, ConversationListItem } from '@/types/conversation.types';
import type { PaginatedResponse } from '@/types/api.types';

import { Spinner } from '@/components/ui/spinner';
import { quickRepliesApi, type QuickReply } from '@/api/quickReplies.api';
import { CACHE_TTL, CACHE_GC_TTL } from '@/lib/constants';
import { useAuthStore, selectUser } from '@/store/auth.store';
interface Props {
  conversationId: string;
  disabled?: boolean;
  replyToMessage?: Message | null;
  onClearReply?: () => void;
}

const QUICK_TEMPLATES = [
  'هل ما زال متوفراً؟',
  'ما آخر سعر؟',
  'أين مكان الاستلام؟',
  'ممكن صور إضافية؟',
] as const;

export function MessageInput({ conversationId, disabled, replyToMessage = null, onClearReply }: Props) {
  const [lastSendError, setLastSendError] = useState<string | null>(null);
  const [hasBody, setHasBody] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadKind, setUploadKind] = useState<'image' | 'audio' | 'file' | null>(null);
  const [recording, setRecording] = useState(false);
  const [quickReplyManagerOpen, setQuickReplyManagerOpen] = useState(false);
  // Floating panels sit above the composer (absolute), so opening or closing
  // them never changes the composer height or pushes the input around.
  const [panel, setPanel] = useState<'attach' | 'quick' | null>(null);
  const composerRootRef = useRef<HTMLDivElement>(null);
  const [quickReplyTitle, setQuickReplyTitle] = useState('');
  const [quickReplyBody, setQuickReplyBody] = useState('');
  const [savingQuickReply, setSavingQuickReply] = useState(false);
  const cancelRecordingRef = useRef(false);
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingStartInFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const lifecycleRef = useRef(0);
  const imagePreviewUrlRef = useRef<string | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const sendMessage = useSendMessage(conversationId);
  const isOnline = useOnlineStatus();
  const queryClient = useQueryClient();
  const currentUser = useAuthStore(selectUser);
  const quickRepliesKey = queryKeys.quickReplies.list(currentUser?.id);
  const quickRepliesQuery = useQuery<QuickReply[]>({
    queryKey: queryKeys.quickReplies.list(currentUser?.id),
    queryFn: async () => (await quickRepliesApi.list()) ?? [],
    enabled: Boolean(currentUser?.id),
    staleTime: CACHE_TTL.quickReplies,
    gcTime: CACHE_GC_TTL.quickReplies,
  });
  const quickReplies = quickRepliesQuery.data ?? [];
  const bodyEditorRef = useRef<MessageBodyEditorHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attachmentRef = useRef<HTMLInputElement>(null);

  // Successful media POSTs already return the canonical message. Update the
  // active thread and list preview directly instead of issuing follow-up GETs.
  function cacheSentMessage(message: Message) {
    // Never inject a newly sent message into historical cursor pages. Doing
    // so duplicates it when the user later loads the next older page and can
    // corrupt the chronological boundary. Reconcile only the newest window.
    const messagePages = queryClient.getQueriesData<PaginatedResponse<Message>>({
      queryKey: queryKeys.conversations.messagesRoot(conversationId),
    });
    for (const [key, current] of messagePages) {
      if (!isNewestConversationMessagesQueryKey(key)) continue;
      if (!current?.items || current.items.some((item) => item.id === message.id)) continue;
      queryClient.setQueryData<PaginatedResponse<Message>>(key, {
        ...current,
        items: [...current.items, message].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
      });
    }
    queryClient.setQueriesData<PaginatedResponse<ConversationListItem>>(
      { queryKey: queryKeys.conversations.mineRoot() },
      (current) => {
        if (!current?.items) return current;
        const items = current.items.map((item) => {
          if (item.id !== conversationId) return item;
          const currentTime = Date.parse(item.lastMessage?.createdAt ?? item.updatedAt);
          const incomingTime = Date.parse(message.createdAt);
          if (Number.isFinite(currentTime) && Number.isFinite(incomingTime) && incomingTime < currentTime) return item;
          return { ...item, lastMessage: message, updatedAt: message.createdAt };
        });
        return { ...current, items: items.sort((a, b) => {
          if (Boolean(a.mySettings?.pinnedAt) !== Boolean(b.mySettings?.pinnedAt)) {
            return a.mySettings?.pinnedAt ? -1 : 1;
          }
          return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        }) };
      },
    );
  }

  async function saveQuickReply() {
    const title = quickReplyTitle.trim();
    const body = quickReplyBody.trim();
    if (!title || !body || savingQuickReply) return;
    setSavingQuickReply(true);
    try {
      const created = await quickRepliesApi.create({ title, body });
      if (!created) return;
      queryClient.setQueryData<QuickReply[]>(quickRepliesKey, (current = []) => [...current, created].sort((a, b) => a.sortOrder - b.sortOrder));
      setQuickReplyTitle('');
      setQuickReplyBody('');
      toast.success('تم حفظ الرد السريع');
    } catch (error) {
      toast.error(parseApiError(error).message || 'تعذر حفظ الرد السريع');
    } finally {
      setSavingQuickReply(false);
    }
  }

  async function removeQuickReply(id: string) {
    try {
      await quickRepliesApi.remove(id);
      queryClient.setQueryData<QuickReply[]>(quickRepliesKey, (current = []) => current.filter((item) => item.id !== id));
      toast.success('تم حذف الرد السريع');
    } catch (error) {
      toast.error(parseApiError(error).message || 'تعذر حذف الرد السريع');
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    lifecycleRef.current += 1;

    return () => {
      mountedRef.current = false;
      lifecycleRef.current += 1;
      if (recordingTimerRef.current) {
        clearTimeout(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      cancelRecordingRef.current = true;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* recorder may already be stopping */ }
      }
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      mediaRecorderRef.current = null;

      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
        imagePreviewUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!panel) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!composerRootRef.current?.contains(event.target as Node)) setPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPanel(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [panel]);

  // Replying from the message menu puts the caret straight into the input.
  useEffect(() => {
    if (replyToMessage?.id) bodyEditorRef.current?.focus();
  }, [replyToMessage?.id]);

  // A reused composer can switch conversations without unmounting. Cancel any
  // pending permission request/recording so a recording cannot land in the
  // previous conversation after navigation.
  useEffect(() => {
    lifecycleRef.current += 1;
    cancelRecordingRef.current = true;
    if (recordingTimerRef.current) {
      clearTimeout(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* recorder may already be stopping */ }
    }
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    recordingStreamRef.current = null;
    mediaRecorderRef.current = null;
    setRecording(false);
    setRecordingStartedAt(null);
  }, [conversationId]);


  function onPickImage(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (attachmentFile) {
      toast.error('أرسل الملف الحالي أو أزله قبل اختيار صورة.');
      return;
    }
    if (!file.type.startsWith('image/')) {
      toast.error('يُسمح بالصور فقط');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('الحد الأقصى 5 ميغابايت');
      return;
    }
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
    }
    const nextPreviewUrl = URL.createObjectURL(file);
    imagePreviewUrlRef.current = nextPreviewUrl;
    setImagePreview(nextPreviewUrl);
    setImageFile(file);
  }

  function onPickAttachment(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (imageFile) {
      toast.error('أرسل الصورة الحالية أو أزلها قبل اختيار ملف.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast.error('الحد الأقصى للملف 15 ميغابايت');
      return;
    }
    setAttachmentFile(file);
  }
  function clearAttachment() { setAttachmentFile(null); }

  function clearImage() {
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
      imagePreviewUrlRef.current = null;
    }
    setImageFile(null);
    setImagePreview(null);
  }

  function cancelRecording() {
    if (!mediaRecorderRef.current) return;
    cancelRecordingRef.current = true;
    if (recordingTimerRef.current) {
      clearTimeout(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    mediaRecorderRef.current.stop();
    toast.message('تم إلغاء التسجيل');
  }

  async function toggleRecording() {
    if (recording || mediaRecorderRef.current) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      return;
    }
    if (recordingStartInFlightRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('التسجيل الصوتي غير مدعوم على هذا الجهاز');
      return;
    }

    const startGeneration = lifecycleRef.current;
    cancelRecordingRef.current = false;
    recordingStartInFlightRef.current = true;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // getUserMedia is not abortable in every browser. If permission resolves
      // after unmount or conversation switch, release the granted hardware
      // stream immediately and never construct/start a recorder.
      if (!mountedRef.current || lifecycleRef.current !== startGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recordingStreamRef.current = stream;

      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
          ? 'audio/ogg;codecs=opus'
          : '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        stream?.getTracks().forEach((track) => track.stop());
        if (recordingStreamRef.current === stream) recordingStreamRef.current = null;
        if (recordingTimerRef.current) {
          clearTimeout(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;

        const isCurrentInstance = mountedRef.current && lifecycleRef.current === startGeneration;
        if (isCurrentInstance) {
          setRecording(false);
          setRecordingStartedAt(null);
        }
        const wasCancelled = cancelRecordingRef.current;
        cancelRecordingRef.current = false;
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        audioChunksRef.current = [];
        if (!isCurrentInstance || wasCancelled || blob.size === 0) return;

        setUploading(true);
        setUploadKind('audio');
        try {
          const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type || 'audio/webm' });
          const sentMessage = await sendConversationMessage(conversationId, {
            kind: 'audio',
            file,
            body: bodyEditorRef.current?.getValue().trim() ?? '',
            ...(replyToMessage?.id ? { replyToMessageId: replyToMessage.id } : {}),
          });
          cacheSentMessage(sentMessage);
          if (mountedRef.current && lifecycleRef.current === startGeneration) {
            bodyEditorRef.current?.clear();
            setHasBody(false);
            setLastSendError(null);
            setUploading(false);
            setUploadKind(null);
          }
          clearMessageDraft(conversationId);
          onClearReply?.();
        } catch (err) {
          const parsed = parseApiError(err);
          if (parsed.queued) {
            if (mountedRef.current && lifecycleRef.current === startGeneration) {
              bodyEditorRef.current?.clear();
              setHasBody(false);
              setLastSendError(null);
            }
            clearMessageDraft(conversationId);
            onClearReply?.();
          } else if (mountedRef.current && lifecycleRef.current === startGeneration) {
            setLastSendError(parsed.message);
            toast.error(parsed.message);
          }
        } finally {
          if (mountedRef.current && lifecycleRef.current === startGeneration) {
            setUploading(false);
            setUploadKind(null);
          }
        }
      };
      mediaRecorderRef.current = recorder;
      setRecordingStartedAt(Date.now());
      setRecording(true);
      recorder.start(250);
      recordingTimerRef.current = setTimeout(() => {
        if (
          mountedRef.current &&
          lifecycleRef.current === startGeneration &&
          mediaRecorderRef.current === recorder &&
          recorder.state === 'recording'
        ) {
          recorder.stop();
          toast.info('تم إيقاف التسجيل بعد دقيقتين.');
        }
      }, 120_000);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (recordingStreamRef.current === stream) recordingStreamRef.current = null;
      if (!mountedRef.current || lifecycleRef.current !== startGeneration) return;
      const name = error instanceof DOMException ? error.name : '';
      if (!window.isSecureContext) {
        toast.error('التسجيل الصوتي يحتاج اتصالاً آمناً (HTTPS).');
      } else if (name === 'NotAllowedError' || name === 'SecurityError') {
        toast.error('تم رفض إذن الميكروفون. اسمح للمتصفح باستخدام الميكروفون من إعدادات الموقع ثم حاول مرة أخرى.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        toast.error('لم يتم العثور على ميكروفون متاح على الجهاز.');
      } else {
        toast.error('تعذّر الوصول إلى الميكروفون. تحقق من إذن الميكروفون ثم حاول مرة أخرى.');
      }
      setRecording(false);
      setRecordingStartedAt(null);
      mediaRecorderRef.current = null;
    } finally {
      recordingStartInFlightRef.current = false;
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = bodyEditorRef.current?.getValue().trim() ?? '';
    if ((!trimmed && !imageFile && !attachmentFile) || sendMessage.isPending || uploading || disabled) return;
    if (imageFile && attachmentFile) {
      toast.error('يمكن إرسال مرفق واحد في كل رسالة. أزل أحد المرفقين ثم حاول مجددًا.');
      return;
    }

    if (attachmentFile) {
      setUploading(true); setUploadKind('file');
      try {
        const sentMessage = await sendConversationMessage(conversationId, { kind: 'file', file: attachmentFile, body: trimmed, ...(replyToMessage?.id ? { replyToMessageId: replyToMessage.id } : {}) });
        cacheSentMessage(sentMessage);
        bodyEditorRef.current?.clear(); setHasBody(false); clearMessageDraft(conversationId); clearAttachment(); setLastSendError(null); onClearReply?.(); void hapticMessageSent();
      }
      catch(err){const parsed=parseApiError(err); if(parsed.queued){bodyEditorRef.current?.clear(); setHasBody(false);clearMessageDraft(conversationId);clearAttachment();setLastSendError(null);onClearReply?.();void hapticMessageSent();}else{setLastSendError(parsed.message);void hapticMessageError();toast.error(parsed.message);}} finally{setUploading(false);setUploadKind(null);} keepComposerFocus(); return;
    }

    if (imageFile) {
      setUploading(true);
      setUploadKind('image');
      try {
        // Large phone photos are costly on slow links. Compress only sizeable
        // still images before both online upload and offline queueing; keep GIF
        // animation intact and fall back to the original if compression fails.
        let uploadImage = imageFile;
        if (imageFile.type.toLowerCase() !== 'image/gif') {
          try {
            uploadImage = await compressImageForPublish(imageFile);
          } catch {
            uploadImage = imageFile;
          }
        }
        const sentMessage = await sendConversationMessage(
          conversationId,
          { kind: 'image', file: uploadImage, body: trimmed, ...(replyToMessage?.id ? { replyToMessageId: replyToMessage.id } : {}) },
          newOfflineOperationId(),
        );
        cacheSentMessage(sentMessage);
        bodyEditorRef.current?.clear(); setHasBody(false);
        setLastSendError(null);
        clearMessageDraft(conversationId);
        clearImage();
        onClearReply?.();
      } catch (err) {
        // FIX N3-IMG-OFFLINE-QUEUED: mirror the text-path behaviour —
        // SW returns 202 {queued:true} which the interceptor rejects as
        // OFFLINE_QUEUED. Treat that as success UX (clear composer) so
        // the user does not re-send and double the image when back online
        // (messages still lack server-side idempotency — see N2).
        const parsed = parseApiError(err);
        if (parsed.queued) {
          bodyEditorRef.current?.clear(); setHasBody(false);
          setLastSendError(null);
          clearMessageDraft(conversationId);
          clearImage();
          onClearReply?.();
        } else {
          setLastSendError(parsed.message);
          toast.error(parsed.message);
        }
      } finally {
        setUploading(false);
        setUploadKind(null);
      }
      // Keep keyboard open on mobile: avoid focus thrash (blur→focus).
      keepComposerFocus();
      return;
    }

    bodyEditorRef.current?.clear(); setHasBody(false);
    clearMessageDraft(conversationId);
    sendMessage.mutate(
      { body: trimmed, operationId: newOfflineOperationId(), ...(replyToMessage?.id ? { replyToMessageId: replyToMessage.id } : {}) },
      {
        onError: (err) => {
          const parsed = parseApiError(err);
          if (!parsed.queued) {
            bodyEditorRef.current?.setValue(trimmed); setHasBody(Boolean(trimmed));
            saveMessageDraft(conversationId, trimmed);
            setLastSendError(parsed.message || 'تعذّر الإرسال');
            void hapticMessageError();
          } else {
            onClearReply?.();
            void hapticMessageSent();
          }
        },
        onSuccess: () => {
          setLastSendError(null);
          onClearReply?.();
          void hapticMessageSent();
        },
      },
    );
    keepComposerFocus();
  }

  /** Re-focus without forcing the soft keyboard to cycle closed/open. */
  function keepComposerFocus() {
    const el = bodyEditorRef.current;
    if (!el) return;
    // If something else already took focus (e.g. file picker), don't steal it.
    // The editor owns the actual textarea and keeps focus stable.
    el.focus();
  }

  if (disabled) {
    return (
      <div className="border-t bg-card/95 px-4 py-4">
        <div className="flex items-center justify-center gap-2 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-muted-foreground">
          <Ban className="h-4 w-4 shrink-0 text-destructive/70" aria-hidden />
          <span>لا يمكنك مراسلة هذا المستخدم</span>
        </div>
      </div>
    );
  }

  const composerBusy = uploading || sendMessage.isPending;
  const canSend =
    (hasBody || Boolean(imageFile) || Boolean(attachmentFile)) && !composerBusy && !recording;
  const hasContent = hasBody || Boolean(imageFile) || Boolean(attachmentFile);
  const quickItems = quickReplies.length
    ? quickReplies
    : QUICK_TEMPLATES.map((body, index) => ({ id: `default-${index}`, title: body, body, sortOrder: index, createdAt: '', updatedAt: '' }));
  const uploadLabel = uploadKind === 'audio' ? 'جاري رفع التسجيل…' : uploadKind === 'image' ? 'جاري إرسال الصورة…' : uploadKind === 'file' ? 'جاري رفع الملف…' : 'جاري الإرسال…';
  const roundButtonClass = 'mb-[2px] flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--wa-accent)] text-white shadow-sm transition-[transform,opacity] active:scale-95 disabled:opacity-60';
  const iconButtonClass = 'flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] transition-colors hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10';

  return (
    <div ref={composerRootRef} className="relative bg-[var(--wa-header)]">
      {/* Floating panels: absolutely positioned above the composer so they
          overlay the thread instead of resizing the composer. */}
      {panel === 'attach' && (
        <div className="absolute bottom-full end-3 z-30 mb-2 flex w-56 flex-col gap-1 rounded-2xl bg-card p-2 shadow-xl ring-1 ring-black/5" role="menu" aria-label="إرفاق">
          <button type="button" role="menuitem" disabled={Boolean(attachmentFile)} onClick={() => { setPanel(null); fileRef.current?.click(); }} className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm hover:bg-muted disabled:opacity-50">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#bf59cf] text-white"><ImagePlus className="h-5 w-5" aria-hidden /></span>صورة
          </button>
          <button type="button" role="menuitem" disabled={Boolean(imageFile)} onClick={() => { setPanel(null); attachmentRef.current?.click(); }} className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm hover:bg-muted disabled:opacity-50">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#5157ae] text-white"><FileText className="h-5 w-5" aria-hidden /></span>ملف
          </button>
        </div>
      )}
      {panel === 'quick' && (
        <div className="absolute inset-x-2 bottom-full z-30 mb-2 max-h-[min(55dvh,22rem)] overflow-y-auto rounded-2xl bg-card p-2 shadow-xl ring-1 ring-black/5" role="group" aria-label="ردود سريعة">
          <div className="flex items-center justify-between px-2 pb-1">
            <p className="text-xs font-semibold text-[var(--wa-meta)]">الردود السريعة</p>
            <button type="button" onClick={() => setQuickReplyManagerOpen((value) => !value)} className="min-h-9 rounded-full px-3 text-xs font-semibold text-[var(--wa-accent-strong)] hover:bg-muted dark:text-[var(--wa-accent)]" aria-expanded={quickReplyManagerOpen}>{quickReplyManagerOpen ? 'تم' : 'إدارة'}</button>
          </div>
          <div className="flex flex-col">
            {quickItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => { bodyEditorRef.current?.setValue(item.body); setHasBody(true); setPanel(null); keepComposerFocus(); }}
                className="min-h-11 rounded-xl px-3 text-start text-sm hover:bg-muted"
              >
                {item.title}
              </button>
            ))}
          </div>
          {quickReplyManagerOpen && (
            <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
              <div className="flex flex-wrap gap-2">
                {quickReplies.map((item) => <div key={item.id} className="flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs"><span className="max-w-40 truncate">{item.title}</span><button type="button" onClick={() => void removeQuickReply(item.id)} className="rounded-full p-1 text-muted-foreground hover:text-destructive" aria-label={`حذف ${item.title}`}><X className="h-3 w-3" /></button></div>)}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input value={quickReplyTitle} onChange={(event) => setQuickReplyTitle(event.target.value)} maxLength={60} placeholder="اسم الرد" aria-label="اسم الرد السريع" className="min-h-10 rounded-lg border bg-background px-3 text-xs" />
                <input value={quickReplyBody} onChange={(event) => setQuickReplyBody(event.target.value)} maxLength={500} placeholder="نص الرد" aria-label="نص الرد السريع" className="min-h-10 rounded-lg border bg-background px-3 text-xs" />
              </div>
              <div className="flex justify-end"><button type="button" onClick={() => void saveQuickReply()} disabled={!quickReplyTitle.trim() || !quickReplyBody.trim() || savingQuickReply} className="min-h-10 rounded-lg bg-[var(--wa-accent)] px-4 text-xs font-semibold text-white disabled:opacity-50">{savingQuickReply ? 'جارٍ الحفظ…' : 'حفظ الرد'}</button></div>
            </div>
          )}
        </div>
      )}

      {!isOnline && (
        <div role="status" aria-live="polite" className="flex items-center gap-2 bg-amber-100 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>لا يوجد اتصال. ستُرسل الرسائل عند عودة الاتصال.</span>
        </div>
      )}
      {lastSendError ? (
        <div role="alert" className="flex items-start gap-2 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1">{lastSendError}</span>
          <button type="button" className="shrink-0 font-semibold underline-offset-2 hover:underline" onClick={() => { setLastSendError(null); bodyEditorRef.current?.requestSubmit(); }}>إعادة</button>
          <button type="button" className="shrink-0 text-muted-foreground" aria-label="إخفاء" onClick={() => setLastSendError(null)}>✕</button>
        </div>
      ) : null}

      {replyToMessage && (
        <div className="mx-2 mt-2 flex items-center gap-2 overflow-hidden rounded-xl bg-[var(--wa-input)] ps-0 pe-1" role="status">
          <span className="self-stretch w-1 shrink-0 bg-[var(--wa-accent)]" aria-hidden />
          <div className="min-w-0 flex-1 py-1.5">
            <p className="text-xs font-semibold text-[var(--wa-accent-strong)] dark:text-[var(--wa-accent)]">الرد على رسالة</p>
            <p className="truncate text-xs text-[var(--wa-meta)]">{replyToMessage.deletedAt ? 'رسالة محذوفة' : (replyToMessage.body || 'مرفق')}</p>
          </div>
          <button type="button" onClick={onClearReply} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] hover:bg-black/5" aria-label="إلغاء الرد"><X className="h-4 w-4" /></button>
        </div>
      )}
      {attachmentFile && (
        <div className="mx-2 mt-2 flex items-center gap-2 rounded-xl bg-[var(--wa-input)] px-3 py-2 text-xs">
          <FileText className="h-5 w-5 shrink-0 text-[var(--wa-accent)]" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[var(--wa-text)]">{attachmentFile.name}</span>
          <button type="button" onClick={clearAttachment} disabled={composerBusy} className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--wa-meta)] hover:bg-black/5" aria-label="إزالة الملف"><X className="h-4 w-4" /></button>
        </div>
      )}
      {imagePreview && (
        <div className="mx-2 mt-2 flex items-center gap-2 rounded-xl bg-[var(--wa-input)] p-2">
          <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imagePreview} alt="معاينة الصورة" className="h-full w-full object-cover" />
            {uploading && <div className="absolute inset-0 flex items-center justify-center bg-black/45"><Spinner size="md" className="h-5 w-5 text-white" /></div>}
          </div>
          <span className="min-w-0 flex-1 text-xs text-[var(--wa-meta)]">{uploading ? uploadLabel : 'صورة جاهزة للإرسال'}</span>
          <button type="button" onClick={clearImage} disabled={composerBusy} className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--wa-meta)] hover:bg-black/5" aria-label="إزالة الصورة"><X className="h-4 w-4" /></button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        aria-busy={composerBusy}
        className="flex items-end gap-2 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <input
          ref={attachmentRef}
          type="file"
          accept=".pdf,.txt,.csv,.json,.zip,.7z,.rar,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
          className="hidden"
          disabled={composerBusy || disabled || Boolean(imageFile)}
          onChange={onPickAttachment}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          disabled={composerBusy || disabled || Boolean(attachmentFile)}
          onChange={onPickImage}
        />

        {recording && (
          <div className="flex min-h-[48px] min-w-0 flex-1 items-center gap-1 rounded-[24px] bg-[var(--wa-input)] ps-1 pe-4">
            <button type="button" onClick={cancelRecording} className={cn(iconButtonClass, 'hover:text-destructive')} aria-label="إلغاء التسجيل" title="إلغاء التسجيل"><Trash2 className="h-5 w-5" /></button>
            <RecordingTimer startedAt={recordingStartedAt} />
          </div>
        )}

        {/* The text pill stays mounted while recording (hidden) so the draft is kept. */}
        <div className={cn(
          'flex min-h-[48px] min-w-0 flex-1 items-end rounded-[24px] bg-[var(--wa-input)] px-1 shadow-sm',
          recording && 'hidden',
        )}>
          <button
            type="button"
            aria-label="الردود السريعة"
            aria-expanded={panel === 'quick'}
            title="الردود السريعة"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setPanel((current) => (current === 'quick' ? null : 'quick'))}
            disabled={composerBusy || disabled}
            className={iconButtonClass}
          >
            <Zap className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            {/* Keep the editor enabled while a text send is pending: disabling it drops focus (closing the mobile keyboard) and blocks typing the next message. Duplicate sends are already prevented by handleSubmit/canSend. It stays disabled during file uploads, whose completion clears the body. */}
            <MessageBodyEditor ref={bodyEditorRef} conversationId={conversationId} disabled={disabled || uploading} placeholder={uploading ? uploadLabel : 'اكتب رسالتك...'} onContentChange={setHasBody} />
          </div>
          <button
            type="button"
            aria-label="إرفاق صورة أو ملف"
            aria-expanded={panel === 'attach'}
            title="إرفاق"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setPanel((current) => (current === 'attach' ? null : 'attach'))}
            disabled={composerBusy || disabled}
            className={iconButtonClass}
          >
            <Paperclip className="h-5 w-5" />
          </button>
        </div>

        {/* One round action button, exactly like WhatsApp: mic when there is
            nothing to send, send arrow when there is, and the same arrow ends
            a recording. Its size never changes. */}
        {recording ? (
          <button type="button" onClick={() => void toggleRecording()} onPointerDown={(event) => event.preventDefault()} aria-label="إيقاف التسجيل وإرساله" title="إرسال التسجيل" className={roundButtonClass}>
            <Send className="h-5 w-5 rtl:-scale-x-100" />
          </button>
        ) : hasContent || composerBusy ? (
          <button
            type="submit"
            aria-label="إرسال"
            onPointerDown={(e) => {
              // Prevent the send button from taking focus on touch devices;
              // that focus transfer is what closes the soft keyboard after send.
              e.preventDefault();
            }}
            disabled={!canSend}
            className={roundButtonClass}
          >
            {composerBusy ? <Spinner size="sm" className="text-white" /> : <Send className="h-5 w-5 rtl:-scale-x-100" />}
          </button>
        ) : (
          <button
            type="button"
            aria-label="تسجيل رسالة صوتية"
            title="تسجيل رسالة صوتية"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => void toggleRecording()}
            disabled={composerBusy}
            className={roundButtonClass}
          >
            <Mic className="h-5 w-5" />
          </button>
        )}
      </form>
    </div>
  );
}
