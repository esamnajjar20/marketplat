/**
 * Unit tests for MessageActionsMenu (message bubble action menu).
 * Place under: frontend/__tests__/components/MessageActionsMenu.test.tsx
 * Run: npx vitest run __tests__/components/MessageActionsMenu.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import type { DisplayMessage } from '@/components/messages/messageTypes';

vi.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({
    handlers: { onPointerDown: () => {}, onPointerMove: () => {}, onPointerUp: () => {}, onPointerCancel: () => {}, onPointerLeave: () => {} },
    consumeFired: () => false,
  }),
}));
vi.mock('@/lib/copyToClipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock('@/components/messages/MediaDownloadButton', () => ({
  downloadConversationMedia: vi.fn(async () => {}),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { MessageActionsMenu } from '@/components/messages/MessageActionsMenu';
import { copyToClipboard } from '@/lib/copyToClipboard';
import { downloadConversationMedia } from '@/components/messages/MediaDownloadButton';
import { toast } from 'sonner';

function makeMessage(overrides: Partial<DisplayMessage> = {}): DisplayMessage {
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: 'other',
    body: 'نص الرسالة',
    imageUrl: null,
    createdAt: '2026-06-01T10:00:00Z',
    ...overrides,
  } as DisplayMessage;
}

const defaultProps = {
  conversationId: 'c1',
  isMine: false,
  markPending: false,
  onMarkMessage: vi.fn(),
  onDeleteRequest: vi.fn(),
  onReplyRequest: vi.fn(),
  onToggleReaction: vi.fn(),
};

async function renderOpen(props: Partial<typeof defaultProps> = {}, message = makeMessage()) {
  const user = setupUser();
  render(
    <MessageActionsMenu {...defaultProps} {...props} message={message}>
      <div>bubble</div>
    </MessageActionsMenu>,
  );
  await user.click(screen.getByRole('button', { name: 'خيارات الرسالة' }));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('menu content', () => {
  it('renders the bubble children', () => {
    render(
      <MessageActionsMenu {...defaultProps} message={makeMessage()}>
        <div>محتوى الفقاعة</div>
      </MessageActionsMenu>,
    );
    expect(screen.getByText('محتوى الفقاعة')).toBeInTheDocument();
  });

  it('opens on click and shows all six quick reactions', async () => {
    await renderOpen();
    for (const emoji of ['👍', '❤️', '😂', '😮', '😢', '🙏']) {
      expect(screen.getByRole('button', { name: `تفاعل ${emoji}` })).toBeInTheDocument();
    }
  });

  it('hides نسخ when the message has no body and تحميل without media', async () => {
    await renderOpen({}, makeMessage({ body: '' }));
    expect(screen.queryByText('نسخ')).not.toBeInTheDocument();
    expect(screen.queryByText('تحميل')).not.toBeInTheDocument();
  });

  it('shows تحميل for media messages and calls the downloader', async () => {
    const user = await renderOpen({}, makeMessage({ imageUrl: 'x.jpg', body: '' }));
    await user.click(screen.getByText('تحميل'));
    expect(downloadConversationMedia).toHaveBeenCalledWith('c1', 'm1', 'image', undefined);
  });

  it('shows حذف الرسالة only for my own messages', async () => {
    await renderOpen({ isMine: false });
    expect(screen.queryByText('حذف الرسالة')).not.toBeInTheDocument();
  });

  it('deletes my own message from the menu', async () => {
    const user = await renderOpen({ isMine: true });
    await user.click(screen.getByText('حذف الرسالة'));
    expect(defaultProps.onDeleteRequest).toHaveBeenCalledWith('m1');
  });
});

describe('actions', () => {
  it('toggles a reaction with active=true for a new reaction', async () => {
    const user = await renderOpen();
    await user.click(screen.getByRole('button', { name: 'تفاعل 👍' }));
    expect(defaultProps.onToggleReaction).toHaveBeenCalledWith({ messageId: 'm1', emoji: '👍', active: true });
  });

  it('toggles off an existing reaction', async () => {
    const message = makeMessage({ reactions: [{ emoji: '❤️', count: 1, reactedByMe: true }] });
    const user = await renderOpen({}, message);
    const btn = screen.getByRole('button', { name: 'إزالة التفاعل ❤️' });
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    await user.click(btn);
    expect(defaultProps.onToggleReaction).toHaveBeenCalledWith({ messageId: 'm1', emoji: '❤️', active: false });
  });

  it('requests a reply', async () => {
    const user = await renderOpen();
    await user.click(screen.getByText('الرد على الرسالة'));
    expect(defaultProps.onReplyRequest).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
  });

  it('copies the body and toasts on success', async () => {
    const user = await renderOpen();
    await user.click(screen.getByText('نسخ'));
    expect(copyToClipboard).toHaveBeenCalledWith('نص الرسالة');
    expect(toast.success).toHaveBeenCalledWith('تم نسخ الرسالة');
  });

  it('stars with the active flag flipped from current state', async () => {
    const user = await renderOpen({}, makeMessage({ isStarredByMe: false }));
    await user.click(screen.getByText('تمييز الرسالة'));
    expect(defaultProps.onMarkMessage).toHaveBeenCalledWith({ messageId: 'm1', kind: 'star', active: true });
  });

  it('unpins a pinned message', async () => {
    const user = await renderOpen({}, makeMessage({ isPinned: true }));
    await user.click(screen.getByText('إلغاء تثبيت الرسالة'));
    expect(defaultProps.onMarkMessage).toHaveBeenCalledWith({ messageId: 'm1', kind: 'pin', active: false });
  });
});
