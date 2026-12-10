import type { Href } from 'expo-router';
import type { ConversationItem } from '@/features/messaging/messaging.api';

const labels = { ad: 'إعلان', product: 'منتج', service: 'خدمة' } as const;

type ConversationContext = Pick<ConversationItem, 'context' | 'ad' | 'serviceRequest'>;

export function getConversationContext(conversation?: ConversationContext | null): {
  title: string; label: string; image?: string | null; href?: Href;
} | null {
  const context = conversation?.context;
  const ad = conversation?.ad;
  const request = conversation?.serviceRequest;
  if (context?.title.trim() && context.id.trim()) {
    const pathname = context.type === 'ad' ? '/ads/[id]' : context.type === 'product' ? '/products/[id]' : '/services/[id]';
    // Use a typed internal route. The server's display URL is not a navigation target.
    return { title: context.title, label: labels[context.type], image: context.imageUrl, href: { pathname, params: { id: context.id } } };
  }
  if (ad?.title.trim() && ad.id.trim()) {
    return { title: ad.title, label: labels.ad, image: ad.images?.[0], href: { pathname: '/ads/[id]', params: { id: ad.id } } };
  }
  if (request?.listing?.title?.trim()) {
    return { title: request.listing.title, label: 'طلب خدمة', image: request.listing.images?.[0],
      href: request.id.trim() ? { pathname: '/service-requests/[id]', params: { id: request.id } } : undefined };
  }
  return null;
}

export function messageReceipt({ isMine, deleted, pending, failed, read }: {
  isMine: boolean; deleted: boolean; pending: boolean; failed: boolean; read: boolean;
}) {
  if (!isMine || deleted) return null;
  if (pending) return failed ? { label: 'تعذّر الإرسال' } : { label: 'بانتظار المزامنة' };
  return read
    ? { label: 'قُرئت', icon: 'checkDouble' as const }
    : { label: 'أُرسلت', icon: 'check' as const };
}
