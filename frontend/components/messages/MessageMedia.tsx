'use client';

import dynamic from 'next/dynamic';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { SafeImg } from '@/components/shared/ui/SafeImg';
import { cn } from '@/lib/utils';
import { getThumbnailUrl } from '@/lib/cloudinary';
import { splitMessageBody } from '@/lib/messageUtils';
import { conversationsApi } from '@/api/conversations.api';
import { FileText, Mic, Camera } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import type { DisplayMessage } from './messageTypes';

const VoiceMessagePlayer = dynamic(
  () => import('./VoiceMessagePlayer').then((module) => module.VoiceMessagePlayer),
);
const MessageImageViewer = dynamic(
  () => import('./MessageImageViewer').then((module) => module.MessageImageViewer),
);
const MediaDownloadButton = dynamic(
  () => import('./MediaDownloadButton').then((module) => module.MediaDownloadButton),
);

type Props = {
  message: DisplayMessage;
  conversationId: string;
  isMine: boolean;
  /** Time + ticks. Rendered inside the text, over the image, or under media-only bubbles. */
  meta?: ReactNode;
};

export const MessageMedia = memo(function MessageMedia({ message, conversationId, isMine, meta }: Props) {
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [useOriginalThumbnail, setUseOriginalThumbnail] = useState(false);
  const [filePreviewOpen, setFilePreviewOpen] = useState(false);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = useState(false);
  const [filePreviewError, setFilePreviewError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const previewRequestRef = useRef(0);
  const isPdf = message.fileMimeType?.toLowerCase().includes('pdf') || message.fileName?.toLowerCase().endsWith('.pdf') === true;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewRequestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setUseOriginalThumbnail(false);
  }, [message.imageUrl]);

  useEffect(() => {
    if (!filePreviewUrl) return;
    return () => URL.revokeObjectURL(filePreviewUrl);
  }, [filePreviewUrl]);

  async function loadPdfPreview() {
    if (filePreviewLoading) return;
    const requestId = ++previewRequestRef.current;
    setFilePreviewLoading(true);
    setFilePreviewError(null);
    try {
      // Use the authenticated Axios client. A same-origin iframe request does
      // not inherit the Bearer token held by the auth store and was returning
      // 401 from the conversation media endpoint.
      const response = await conversationsApi.downloadMedia(conversationId, message.id, 'file');
      if (!mountedRef.current || previewRequestRef.current !== requestId) return;
      const blob = response.data;
      if (!(blob instanceof Blob) || blob.size === 0) {
        throw new Error('The PDF response is empty or invalid');
      }

      const contentType = blob.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      if (contentType === 'text/html' || contentType === 'application/json' || contentType.includes('problem+json')) {
        throw new Error('The media endpoint returned an error document instead of a PDF');
      }

      // Some proxies omit the MIME type. The action is offered only for PDF
      // attachments, so normalize an absent/octet-stream type for the viewer.
      const pdfBlob = contentType === 'application/pdf'
        ? blob
        : new Blob([blob], { type: 'application/pdf' });
      const objectUrl = URL.createObjectURL(pdfBlob);
      if (!mountedRef.current || previewRequestRef.current !== requestId) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      setFilePreviewUrl(objectUrl);
    } catch {
      if (mountedRef.current && previewRequestRef.current === requestId) {
        setFilePreviewError('تعذرت معاينة الملف. يمكنك إعادة المحاولة أو تحميله.');
      }
    } finally {
      if (mountedRef.current && previewRequestRef.current === requestId) {
        setFilePreviewLoading(false);
      }
    }
  }

  function togglePdfPreview() {
    if (filePreviewOpen) {
      previewRequestRef.current += 1;
      setFilePreviewOpen(false);
      setFilePreviewUrl(null);
      setFilePreviewError(null);
      setFilePreviewLoading(false);
      return;
    }
    setFilePreviewOpen(true);
    if (!filePreviewUrl && !filePreviewLoading) void loadPdfPreview();
  }

  const hasText = Boolean(message.body && message.body !== '📷' && message.body !== '🎤 رسالة صوتية');
  const hasImage = Boolean(message.imageUrl || message.clientHasImage);
  const hasAnyMedia = hasImage || Boolean(message.audioUrl || message.fileUrl || message.clientHasAudio || message.clientHasFile);
  // Image without a caption: the time sits on top of the picture.
  const metaOnImage = hasImage && !hasText && !message.audioUrl && !message.fileUrl;

  if (message.deletedAt) {
    return (
      <div className="relative">
        <p className="wa-text">
          <span className="opacity-80">تم حذف هذه الرسالة</span>
          <span className="wa-spacer" aria-hidden />
        </p>
        {meta && <span className="wa-meta">{meta}</span>}
      </div>
    );
  }

  const bodyNodes = hasText && message.body
    ? splitMessageBody(message.body).map((part, i) => part.type === 'link' && part.href
      ? <a key={i} href={part.href} target="_blank" rel="noopener noreferrer" className="text-[#53bdeb] underline underline-offset-2" onClick={(e) => e.stopPropagation()}>{part.value}</a>
      : <span key={i}>{part.value}</span>)
    : null;

  return (
    <>
      {message.audioUrl && (
        <div className="mb-0.5 min-w-[13.5rem]">
          <VoiceMessagePlayer src={message.audioUrl} variant={isMine ? 'mine' : 'theirs'} />
        </div>
      )}
      {message.imageUrl && (
        <div className="relative max-w-full">
          <button
            type="button"
            className="block max-w-full cursor-pointer overflow-hidden rounded-[6px] bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--wa-accent)]"
            onClick={(event) => {
              event.stopPropagation();
              setImagePreviewOpen(true);
            }}
            aria-label="معاينة الصورة بالحجم الكامل"
            title="اضغط لعرض الصورة بالحجم الكامل"
          >
            <SafeImg
              src={useOriginalThumbnail ? message.imageUrl : getThumbnailUrl(message.imageUrl, 480, 360)}
              alt="صورة مرفقة"
              onError={() => {
                if (!useOriginalThumbnail) setUseOriginalThumbnail(true);
              }}
              className="block max-h-[22rem] min-h-[8rem] w-full min-w-[12rem] max-w-[min(100%,20rem)] rounded-[6px] bg-black/10 object-cover"
            />
          </button>
          {metaOnImage && meta && <span className="pointer-events-none absolute bottom-1.5 end-1.5">{meta}</span>}
          {imagePreviewOpen && (
            <MessageImageViewer
              images={[{ id: message.id, imageUrl: message.imageUrl, alt: 'صورة مرفقة في المحادثة' }]}
              conversationId={conversationId}
              initialIndex={0}
              open
              onOpenChange={setImagePreviewOpen}
            />
          )}
        </div>
      )}
      {message.fileUrl && (
        <div className="mb-0.5 w-[min(100%,18rem)] min-w-[13rem] space-y-1.5 rounded-md bg-black/[0.06] p-2 dark:bg-white/[0.06]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--wa-accent)]/15 text-[var(--wa-accent-strong)] dark:text-[var(--wa-accent)]"><FileText className="h-5 w-5" aria-hidden /></div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium" title={message.fileName ?? undefined}>{message.fileName ?? 'ملف مرفق'}</p>
              {message.fileSize ? <p className="text-2xs text-[var(--wa-meta)]">{message.fileSize < 1048576 ? `${Math.round(message.fileSize / 1024)} KB` : `${(message.fileSize / 1048576).toFixed(1)} MB`}</p> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1 border-t border-[var(--wa-divider)] pt-1">
            <a href={message.fileUrl} target="_blank" rel="noopener noreferrer" className="rounded-md px-2 py-1.5 text-xs font-semibold text-[var(--wa-accent-strong)] hover:bg-black/5 dark:text-[var(--wa-accent)] dark:hover:bg-white/10" onClick={(e) => e.stopPropagation()}>فتح الملف</a>
            {isPdf && (
              <button type="button" onClick={togglePdfPreview} className="rounded-md px-2 py-1.5 text-xs font-semibold text-[var(--wa-accent-strong)] hover:bg-black/5 dark:text-[var(--wa-accent)] dark:hover:bg-white/10" aria-expanded={filePreviewOpen}>
                {filePreviewOpen ? 'إخفاء المعاينة' : 'معاينة داخل المحادثة'}
              </button>
            )}
            <MediaDownloadButton conversationId={conversationId} messageId={message.id} kind="file" fileName={message.fileName} label="تحميل الملف" className="h-8 min-h-8 px-2 text-[var(--wa-accent-strong)] dark:text-[var(--wa-accent)]" />
          </div>
          {isPdf && filePreviewOpen && (
            <div className="space-y-2" aria-live="polite">
              {filePreviewLoading && (
                <div className="flex min-h-28 items-center justify-center gap-2 rounded-lg border border-border bg-background text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  <span>جارٍ تحميل المعاينة…</span>
                </div>
              )}
              {filePreviewError && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
                  <p>{filePreviewError}</p>
                  <button type="button" onClick={() => void loadPdfPreview()} disabled={filePreviewLoading} className="mt-2 font-semibold text-primary underline underline-offset-2 disabled:opacity-60">
                    إعادة المحاولة
                  </button>
                </div>
              )}
              {filePreviewUrl && (
                <iframe
                  src={filePreviewUrl}
                  title={message.fileName || 'معاينة ملف PDF'}
                  className="h-[min(60vh,28rem)] w-full rounded-lg border border-border bg-background"
                />
              )}
            </div>
          )}
        </div>
      )}
      {!message.imageUrl && message.clientHasImage && (
        <div className="relative mb-0.5 flex h-28 w-[12rem] items-center justify-center rounded-md bg-black/10 text-[var(--wa-meta)]" aria-label="صورة بانتظار الإرسال"><Camera className="h-7 w-7" aria-hidden />{metaOnImage && meta && <span className="absolute bottom-1.5 end-1.5">{meta}</span>}</div>
      )}
      {!message.fileUrl && message.clientHasFile && (
        <div className="mb-0.5 flex min-w-[12rem] items-center gap-2 rounded-md bg-black/[0.06] px-3 py-2 text-sm dark:bg-white/[0.06]"><FileText className="h-4 w-4 shrink-0" aria-hidden /><span className="truncate">{message.clientFileName ?? 'ملف'}</span></div>
      )}
      {!message.audioUrl && message.clientHasAudio && (
        <div className="mb-0.5 flex min-w-[12rem] items-center gap-2 rounded-md bg-black/[0.06] px-3 py-2 text-sm dark:bg-white/[0.06]" aria-label="رسالة صوتية بانتظار الإرسال"><Mic className="h-4 w-4 shrink-0" aria-hidden /><span>رسالة صوتية</span></div>
      )}
      {hasText && (
        <div className={cn('relative', hasAnyMedia && 'mt-1')}>
          <p className="wa-text">
            {bodyNodes}
            <span className={cn('wa-spacer', isMine && 'wa-spacer-out')} aria-hidden />
          </p>
          {meta && <span className="wa-meta">{meta}</span>}
        </div>
      )}
      {!hasText && !metaOnImage && meta && <div className="mt-0.5 flex justify-end">{meta}</div>}
    </>
  );
});
