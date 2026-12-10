'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Trash2, X } from 'lucide-react';
import { getFullscreenImageUrl, getAvatarUrl } from '@/lib/cloudinary';
import { SafeImage } from '@/components/shared/ui/SafeImage';
import { useDeleteStory, useViewStory } from '@/hooks/mutations/useStoryMutations';
import { useStoryViewers } from '@/hooks/queries/useStories';
import type { StoryGroup } from '@/api/stories.api';
import { resolveStoryBackground } from '@/lib/storyBackgrounds';
import { formatHourMinute } from '@/lib/formatters';

export function StoryViewer({ group, onClose }: { group: StoryGroup; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [showViewers, setShowViewers] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Stories deleted in this session are dropped locally: `group` is a snapshot
  // from the feed, so without this "previous" navigated back onto a story that
  // had just been deleted.
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const stories = useMemo(
    () => group.stories.filter((item) => !removedIds.includes(item.id)),
    [group.stories, removedIds],
  );
  const story = stories[index];
  const { mutate: markViewed } = useViewStory();
  const remove = useDeleteStory();
  const { data: viewers = [] } = useStoryViewers(story?.id ?? '', showViewers && Boolean(story?.isOwner));
  // FIX STORY-TIMER-01: onClose/markViewed are inline/unstable references;
  // as effect deps they restarted the 5s timer on every parent re-render
  // (e.g. each feed refetch), so stories never advanced reliably. Keep them
  // in refs. Also pause auto-advance while the viewers panel is open — it used
  // to close the story 5s after the owner opened the viewers list.
  const onCloseRef = useRef(onClose);
  const markViewedRef = useRef(markViewed);
  useEffect(() => {
    onCloseRef.current = onClose;
    markViewedRef.current = markViewed;
  });
  const [filled, setFilled] = useState(false);
  const lastIndex = stories.length - 1;

  useEffect(() => {
    setFilled(false);
    const raf = window.requestAnimationFrame(() => setFilled(true));
    return () => window.cancelAnimationFrame(raf);
  }, [index]);

  useEffect(() => {
    if (!story?.id) return;
    if (!story.viewed && !story.isOwner) markViewedRef.current(story.id);
  }, [story?.id, story?.viewed, story?.isOwner]);

  useEffect(() => {
    // The viewers panel only exists for the owner; a non-owner must never pause the timer.
    if (!story || (showViewers && story.isOwner) || confirmDelete) return;
    const timer = window.setTimeout(() => {
      if (index < lastIndex) setIndex((i) => i + 1);
      else onCloseRef.current();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [story?.id, index, lastIndex, showViewers, confirmDelete]);

  const progress = useMemo(
    () => stories.map((_, i) => (i < index ? 100 : i === index && filled ? 100 : 0)),
    [stories, index, filled],
  );

  if (!story) return null;

  async function deleteCurrent() {
    if (!story || remove.isPending) return;
    try {
      await remove.mutateAsync(story.id);
    } catch {
      // The mutation hook already surfaces the error; keep the viewer open.
      setConfirmDelete(false);
      return;
    }
    setConfirmDelete(false);
    setShowViewers(false);
    setRemovedIds((ids) => [...ids, story.id]);
    // The next story slides into the same index; close when none is left.
    if (index >= stories.length - 1) {
      if (stories.length <= 1) onClose();
      else setIndex(index - 1);
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/95 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={`ستوري ${group.user.name}`}>
      <div className="relative h-full w-full max-w-md overflow-hidden bg-black sm:h-[92vh] sm:rounded-3xl sm:shadow-2xl">
        <div className="absolute inset-x-3 top-3 z-20 flex gap-1">
          {stories.map((_, i) => <div key={i} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
            <div className="h-full rounded-full bg-white" style={{ width: `${progress[i] ?? 0}%`, transition: i === index ? 'width 5s linear' : undefined }} />
          </div>)}
        </div>
        <div className="absolute inset-x-4 top-7 z-20 flex items-center justify-between text-white">
          <div className="flex items-center gap-2">
            <SafeImage variant="avatar" src={getAvatarUrl(group.user.avatarUrl ?? '', 72)} alt="" width={38} height={38} className="h-9 w-9 rounded-full object-cover ring-2 ring-white/30" />
            <div>
              <p className="text-sm font-semibold">
                {group.user.name}
              </p>
              <p className="text-2xs text-white/70">
                {formatHourMinute(story.createdAt)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {story.isOwner && <button type="button" onClick={() => setShowViewers((v) => !v)} className="rounded-full bg-black/30 p-2 hover:bg-black/50" aria-label="المشاهدون">
              <Eye className="h-5 w-5" />
            </button>}
            {story.isOwner && <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-full bg-black/30 p-2 hover:bg-destructive/70" aria-label="حذف القصة">
              <Trash2 className="h-5 w-5" />
            </button>}
            <button type="button" onClick={onClose} className="rounded-full bg-black/30 p-2 hover:bg-black/50" aria-label="إغلاق">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {story.mediaUrl ? <SafeImage src={getFullscreenImageUrl(story.mediaUrl, 1000)} alt={story.text ? `قصة ${group.user.name}: ${story.text}` : `قصة ${group.user.name}`} fill priority className="object-contain" sizes="(max-width: 640px) 100vw, 448px" /> : <div className={`absolute inset-0 flex items-center justify-center bg-gradient-to-br ${resolveStoryBackground(story.background)} p-8 text-center text-3xl font-bold leading-relaxed text-white`}>
          {story.text}
        </div>}
        {story.mediaUrl && story.text && <div className="absolute inset-x-5 bottom-8 rounded-2xl bg-black/45 px-4 py-3 text-center text-lg font-semibold text-white backdrop-blur-sm">
          {story.text}
        </div>}

        <button type="button" onClick={() => setIndex((i) => Math.max(0, i - 1))} disabled={index === 0} className="absolute start-2 top-1/2 z-20 rounded-full bg-black/20 p-2 text-white disabled:invisible" aria-label="القصة السابقة">
          <ChevronRight className="h-7 w-7" />
        </button>
        <button type="button" onClick={() => index < stories.length - 1 ? setIndex((i) => i + 1) : onClose()} className="absolute end-2 top-1/2 z-20 rounded-full bg-black/20 p-2 text-white" aria-label="القصة التالية">
          <ChevronLeft className="h-7 w-7" />
        </button>

        {confirmDelete && story.isOwner && <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-6" role="alertdialog" aria-modal="true" aria-label="تأكيد حذف القصة">
          <div className="w-full max-w-xs rounded-2xl bg-background p-5 text-foreground shadow-lg">
            <p className="text-base font-bold">حذف القصة؟</p>
            <p className="mt-1 text-sm text-muted-foreground">سيتم حذف هذه القصة نهائياً ولا يمكن التراجع عن ذلك.</p>
            <div className="mt-4 flex gap-2">
              <button type="button" disabled={remove.isPending} onClick={() => void deleteCurrent()} className="flex-1 rounded-lg bg-destructive px-3 py-2 text-sm font-semibold text-destructive-foreground disabled:opacity-60">{remove.isPending ? 'جارٍ الحذف…' : 'حذف'}</button>
              <button type="button" disabled={remove.isPending} onClick={() => setConfirmDelete(false)} className="flex-1 rounded-lg border border-border px-3 py-2 text-sm font-semibold disabled:opacity-60">إلغاء</button>
            </div>
          </div>
        </div>}

        {showViewers && story.isOwner && <div className="absolute inset-x-3 bottom-3 z-30 max-h-64 overflow-y-auto rounded-2xl border border-white/10 bg-black/75 p-3 text-white backdrop-blur-xl">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-semibold">المشاهدون ({story.viewCount})</span>
            <button type="button" onClick={() => setShowViewers(false)} className="text-white/60">إغلاق</button>
          </div>
          {viewers.length === 0 ? <p className="text-xs text-white/60">لا توجد مشاهدات بعد.</p> : viewers.map((item) => <div key={item.viewer.id} className="flex items-center gap-2 border-b border-white/10 py-2 last:border-0">
            <SafeImage variant="avatar" src={getAvatarUrl(item.viewer.avatarUrl ?? '', 48)} alt="" width={32} height={32} className="h-8 w-8 rounded-full object-cover" />
            <span className="text-sm">
              {item.viewer.name}
            </span>
          </div>)}
        </div>}
      </div>
    </div>
  );
}
