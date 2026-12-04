/**
 * Desktop empty pane when no conversation is selected (WhatsApp Web style).
 * Mobile never sees this — layout shows the inbox list instead.
 */
import type { Metadata } from 'next';
import { Lock, MessageSquare } from 'lucide-react';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'الرسائل', noIndex: true });

export default function MessagesPage() {
  return (
    <div className="wa-thread hidden h-full flex-col items-center justify-center gap-4 border-b-[6px] border-[var(--wa-accent)] bg-[var(--wa-header)] p-10 text-center lg:flex">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--wa-accent)]/15 text-[var(--wa-accent-strong)] dark:text-[var(--wa-accent)]">
        <MessageSquare className="h-10 w-10" aria-hidden />
      </div>
      <div className="max-w-sm space-y-2">
        <p className="text-2xl font-light text-foreground">اختر محادثة</p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          اختر محادثة من القائمة لعرض الرسائل والرد فوراً، وتفاوض داخل المنصة دون الدفع مقدّماً خارجها.
        </p>
      </div>
      <p className="mt-6 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="h-3 w-3" aria-hidden />
        محادثاتك داخل المنصة فقط
      </p>
    </div>
  );
}
