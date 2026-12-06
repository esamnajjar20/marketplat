/**
 * Unit tests for ConversationRow (inbox list row).
 * Place under: frontend/__tests__/components/ConversationRow.test.tsx
 * Run: npx vitest run __tests__/components/ConversationRow.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import type { ConversationListItem } from '@/types/conversation.types';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/shared/ui/SafeImage', () => ({
  SafeImage: ({ alt }: any) => <span data-testid="avatar" aria-label={alt} />,
}));
vi.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({ handlers: {}, consumeFired: () => false }),
}));
vi.mock('@/lib/cloudinary', () => ({
  getAvatarUrl: (url: string) => url || 'placeholder.svg',
}));

import { ConversationRow } from '@/components/messages/ConversationRow';

const buyer = { id: 'buyer-1', name: 'أحمد المشتري', avatarUrl: '' };
const seller = { id: 'seller-1', name: 'سالم البائع', avatarUrl: '' };

function makeConversation(overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: 'conv-1',
    adId: null,
    serviceRequestId: null,
    buyerId: buyer.id,
    sellerId: seller.id,
    pinnedAt: null,
    archivedAt: null,
    createdAt: '2026-06-01T10:00:00Z',
    updatedAt: new Date().toISOString(),
    ad: null,
    serviceRequest: null,
    buyer,
    seller,
    unreadCount: 0,
    lastMessage: null,
    ...overrides,
  } as ConversationListItem;
}

const defaultProps = {
  userId: buyer.id,
  selectedId: undefined,
  isOnline: false,
  isFlagPending: false,
  isLast: false,
  onSetFlags: vi.fn(),
  onDelete: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('rendering', () => {
  it('shows the other party: seller for the buyer, buyer for the seller', () => {
    const { rerender } = render(<ConversationRow {...defaultProps} conversation={makeConversation()} />);
    expect(screen.getByText('سالم البائع')).toBeInTheDocument();
    rerender(<ConversationRow {...defaultProps} userId={seller.id} conversation={makeConversation()} />);
    expect(screen.getByText('أحمد المشتري')).toBeInTheDocument();
  });

  it('links to the conversation thread', () => {
    render(<ConversationRow {...defaultProps} conversation={makeConversation()} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/messages/conv-1');
  });

  it('falls back to محادثة عامة with no last message and no context', () => {
    render(<ConversationRow {...defaultProps} conversation={makeConversation()} />);
    expect(screen.getByText('محادثة عامة')).toBeInTheDocument();
  });

  it('shows the context label when there is no last message', () => {
    const conv = makeConversation({ ad: { title: 'آيفون 13' } as any });
    render(<ConversationRow {...defaultProps} conversation={conv} />);
    expect(screen.getByText('آيفون 13')).toBeInTheDocument();
  });

  it('marks soft-deleted last messages', () => {
    const conv = makeConversation({
      lastMessage: { id: 'm1', senderId: seller.id, deletedAt: '2026-06-01T11:00:00Z', body: '' } as any,
    });
    render(<ConversationRow {...defaultProps} conversation={conv} />);
    expect(screen.getByText('تم حذف هذه الرسالة')).toBeInTheDocument();
  });

  it('labels image, audio and file previews in Arabic', () => {
    const base = { id: 'm1', senderId: seller.id, body: '' } as any;
    const { rerender } = render(
      <ConversationRow {...defaultProps} conversation={makeConversation({ lastMessage: { ...base, imageUrl: 'x.jpg' } })} />,
    );
    expect(screen.getByText('صورة')).toBeInTheDocument();
    rerender(<ConversationRow {...defaultProps} conversation={makeConversation({ lastMessage: { ...base, audioUrl: 'x.ogg' } })} />);
    expect(screen.getByText('رسالة صوتية')).toBeInTheDocument();
    rerender(<ConversationRow {...defaultProps} conversation={makeConversation({ lastMessage: { ...base, fileUrl: 'x.pdf', fileName: 'عقد.pdf' } })} />);
    expect(screen.getByText('عقد.pdf')).toBeInTheDocument();
  });

  it('shows the unread badge, capped at 9+', () => {
    const { rerender } = render(
      <ConversationRow {...defaultProps} conversation={makeConversation({ unreadCount: 4 })} />,
    );
    expect(screen.getByLabelText('4 رسالة غير مقروءة')).toHaveTextContent('4');
    rerender(<ConversationRow {...defaultProps} conversation={makeConversation({ unreadCount: 12 })} />);
    expect(screen.getByLabelText('12 رسالة غير مقروءة')).toHaveTextContent('9+');
  });

  it('shows the online indicator only when the other party is online', () => {
    const { rerender } = render(<ConversationRow {...defaultProps} conversation={makeConversation()} />);
    expect(screen.queryByLabelText('متصل الآن')).not.toBeInTheDocument();
    rerender(<ConversationRow {...defaultProps} isOnline conversation={makeConversation()} />);
    expect(screen.getByLabelText('متصل الآن')).toBeInTheDocument();
  });

  it('shows pinned and muted indicators from mySettings', async () => {
    const conv = makeConversation({
      mySettings: { pinnedAt: '2026-06-01T00:00:00Z', archivedAt: null, deletedAt: null, mutedUntil: new Date(Date.now() + 3600_000).toISOString() },
    });
    render(<ConversationRow {...defaultProps} conversation={conv} />);
    expect(screen.getByLabelText('مثبّتة')).toBeInTheDocument();
    // `now` initializes in a microtask (useNowAfterMount) before muted evaluates.
    expect(await screen.findByLabelText('عدم الإزعاج')).toBeInTheDocument();
  });
});

describe('menu actions', () => {
  async function openMenu() {
    const user = setupUser();
    render(<ConversationRow {...defaultProps} conversation={makeConversation()} />);
    await user.click(screen.getByRole('button', { name: 'خيارات محادثة سالم البائع' }));
    return user;
  }

  it('pins and unpins from the menu', async () => {
    await openMenu();
    await setupUser().click(await screen.findByText('تثبيت المحادثة'));
    expect(defaultProps.onSetFlags).toHaveBeenCalledWith({ id: 'conv-1', pinned: true });
  });

  it('archives from the menu', async () => {
    await openMenu();
    await setupUser().click(await screen.findByText('أرشفة المحادثة'));
    expect(defaultProps.onSetFlags).toHaveBeenCalledWith({ id: 'conv-1', archived: true });
  });

  it('mutes for 8 hours from the menu', async () => {
    await openMenu();
    await setupUser().click(await screen.findByText('عدم الإزعاج لمدة 8 ساعات'));
    const call = defaultProps.onSetFlags.mock.calls[0][0];
    expect(call.id).toBe('conv-1');
    expect(new Date(call.mutedUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it('deletes from the menu', async () => {
    await openMenu();
    await setupUser().click(await screen.findByText('حذف المحادثة'));
    expect(defaultProps.onDelete).toHaveBeenCalledWith('conv-1');
  });

  it('offers unmute when the conversation is muted', async () => {
    const user = setupUser();
    const conv = makeConversation({
      mySettings: { pinnedAt: null, archivedAt: null, deletedAt: null, mutedUntil: new Date(Date.now() + 3600_000).toISOString() },
    });
    render(<ConversationRow {...defaultProps} conversation={conv} />);
    await user.click(screen.getByRole('button', { name: 'خيارات محادثة سالم البائع' }));
    await user.click(await screen.findByText('تشغيل الإشعارات'));
    expect(defaultProps.onSetFlags).toHaveBeenCalledWith({ id: 'conv-1', mutedUntil: null });
  });
});
