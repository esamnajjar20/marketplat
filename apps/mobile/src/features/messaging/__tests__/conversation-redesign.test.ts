import { describe, expect, it } from 'vitest';
import { getConversationContext, messageReceipt } from '@/components/messages/conversation-presentation';

const receipt = { isMine: true, deleted: false, pending: false, failed: false, read: false };
describe('messageReceipt', () => {
  it('describes an acknowledged message as sent, not delivered', () => {
    expect(messageReceipt(receipt)).toEqual({ label: 'أُرسلت', icon: 'check' });
    expect(messageReceipt({ ...receipt, read: true })).toEqual({ label: 'قُرئت', icon: 'checkDouble' });
  });
  it('gives local pending and failed messages priority over read metadata', () => {
    expect(messageReceipt({ ...receipt, pending: true, read: true })).toEqual({ label: 'بانتظار المزامنة' });
    expect(messageReceipt({ ...receipt, pending: true, failed: true })).toEqual({ label: 'تعذّر الإرسال' });
  });
  it('omits receipts on incoming and deleted messages', () => {
    expect(messageReceipt({ ...receipt, isMine: false, read: true })).toBeNull();
    expect(messageReceipt({ ...receipt, deleted: true, read: true })).toBeNull();
  });
});

describe('getConversationContext', () => {
  it.each([
    ['ad', '/ads/[id]'], ['product', '/products/[id]'], ['service', '/services/[id]'],
  ] as const)('builds an internal route for %s, independently of the supplied display URL', (type, pathname) => {
    const item = getConversationContext({ context: { type, id: 'target', title: 'العنوان', url: 'https://example.test' } });
    expect(item?.href).toEqual({ pathname, params: { id: 'target' } });
    expect(item?.title).toBe('العنوان');
  });
  it('supports legacy ad and service request context without guessing the listing ID', () => {
    expect(getConversationContext({ ad: { id: 'ad-1', title: 'هاتف', images: ['photo'] } })).toMatchObject({
      href: { pathname: '/ads/[id]', params: { id: 'ad-1' } }, image: 'photo',
    });
    expect(getConversationContext({ serviceRequest: { id: 'request-1', listing: { title: 'صيانة' } } })?.href)
      .toEqual({ pathname: '/service-requests/[id]', params: { id: 'request-1' } });
  });
  it('does not show an empty card or invent a destination for a missing ID', () => {
    expect(getConversationContext({})).toBeNull();
    expect(getConversationContext({ serviceRequest: { id: '', listing: { title: 'صيانة' } } })?.href).toBeUndefined();
  });
});
