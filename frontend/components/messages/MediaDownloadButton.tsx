'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { conversationsApi } from '@/api/conversations.api';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

import { Spinner } from '@/components/ui/spinner';
interface Props {
  conversationId: string;
  messageId: string;
  kind: 'image' | 'audio' | 'file';
  fileName?: string | null;
  className?: string;
  label?: string;
}

const EXTENSION_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
};

/** Downloads a message attachment through the authenticated API client. Throws on failure. */
export async function downloadConversationMedia(
  conversationId: string,
  messageId: string,
  kind: 'image' | 'audio' | 'file',
  fileName?: string | null,
): Promise<void> {
  const response = await conversationsApi.downloadMedia(conversationId, messageId, kind);
  const blob = response.data;
  if (!(blob instanceof Blob) || blob.size === 0) throw new Error('empty download');
  const url = URL.createObjectURL(blob);
  const extension = EXTENSION_BY_MIME[blob.type.split(';')[0]?.trim().toLowerCase() ?? ''] ?? 'bin';
  const fallbackName = kind === 'audio'
    ? `voice-${messageId}.${extension}`
    : kind === 'image'
      ? `image-${messageId}.${extension}`
      : `attachment-${messageId}.${extension}`;
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName?.trim() || fallbackName;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function MediaDownloadButton({ conversationId, messageId, kind, fileName, className, label = 'تحميل الملف' }: Props) {
  const [loading, setLoading] = useState(false);
  async function download() {
    if (loading) return;
    setLoading(true);
    try {
      await downloadConversationMedia(conversationId, messageId, kind, fileName);
      toast.success('بدأ تحميل الملف');
    } catch {
      toast.error('تعذّر تحميل الملف. حاول مرة أخرى.');
    } finally {
      setLoading(false);
    }
  }
  return (
    <button type="button" onClick={() => void download()} disabled={loading} className={cn('inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-primary hover:bg-primary/10 disabled:opacity-60', className)} aria-label={label}>
      {loading ? <Spinner size="sm" /> : <Download className="h-4 w-4" />}
      <span>{loading ? 'جارٍ التحميل…' : label}</span>
    </button>
  );
}
