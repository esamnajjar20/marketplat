/**
 * Unit tests for ChatMessageRow.
 * Place under: frontend/__tests__/components/ChatMessageRow.test.tsx
 * Run: npx vitest run __tests__/components/ChatMessageRow.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/lib/messageUtils', () => ({ messageDayLabel: vi.fn(() => 'اليوم') }));
vi.mock('@/components/shared/cards/useNowAfterMount', () => ({ useNowAfterMount: () => Date.now() }));
vi.mock('@/lib/conflictClassifier', () => ({ classifyHttpConflict: vi.fn(() => ({ isTerminal: false, message: 'سبب الفشل' })) }));
vi.mock('@/components/messages/MessageActionsMenu', () => ({
  MessageActionsMenu: ({ children }: any) => <div data-testid="actions-menu">{children}</div>,
}));
vi.mock('@/components/messages/MessageMedia', () => ({
  MessageMedia: ({ message }: any) => <div data-testid="media" data-body={message.body ?? ''} />,
}));
vi.mock('@/components/messages/MessageQueuedActions', () => ({
  MessageQueuedActions: ({ message }: any) =>
    message.clientStatus === 'failed' ? <div data-testid="queued-actions" /> : null,
}));
vi.mock('@/components/messages/MessageStatusBar', () => ({ MessageStatusBar: () => null }));

import { ChatMessageRow } from '@/components/messages/ChatMessageRow';
import { classifyHttpConflict } from '@/lib/conflictClassifier';

const noop = vi.fn();
const baseProps = {
  showDay: false,
  tight: false,
  isMine: true,
  conversationId: 'c1',
  isRetrying: false,
  retryBlocked: false,
  markPending: false,
  onMarkMessage: noop,
  onDeleteRequest: noop,
  onReplyRequest: noop,
  onToggleReaction: noop,
  onRetryQueued: noop,
  onDiscardQueued: noop,
  onCancelQueued: noop,
  onEditQueued: noop,
};

const baseMessage = {
  id: 'm1',
  senderId: 'me',
  body: 'مرحبًا',
  createdAt: '2026-12-06T10:00:00Z',
  deletedAt: null,
  clientStatus: 'sent',
  reactions: [],
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  (classifyHttpConflict as ReturnType<typeof vi.fn>).mockReturnValue({ isTerminal: false, message: 'سبب الفشل' });
});

describe('ChatMessageRow', () => {
  it('wraps delivered messages in the actions menu', () => {
    render(<ChatMessageRow {...baseProps} message={baseMessage} />);
    expect(screen.getByTestId('actions-menu')).toBeInTheDocument();
    expect(screen.getByTestId('media')).toHaveAttribute('data-body', 'مرحبًا');
  });

  it('skips the menu for deleted, optimistic and queued messages', () => {
    const { rerender } = render(<ChatMessageRow {...baseProps} message={{ ...baseMessage, deletedAt: '2026-12-06T11:00:00Z' }} />);
    expect(screen.queryByTestId('actions-menu')).not.toBeInTheDocument();
    rerender(<ChatMessageRow {...baseProps} message={{ ...baseMessage, id: 'optimistic-1' }} />);
    expect(screen.queryByTestId('actions-menu')).not.toBeInTheDocument();
    rerender(<ChatMessageRow {...baseProps} message={{ ...baseMessage, clientStatus: 'queued' }} />);
    expect(screen.queryByTestId('actions-menu')).not.toBeInTheDocument();
  });

  it('shows the day separator only when asked', () => {
    const { rerender } = render(<ChatMessageRow {...baseProps} message={baseMessage} />);
    expect(screen.queryByText('اليوم')).not.toBeInTheDocument();
    rerender(<ChatMessageRow {...baseProps} showDay message={baseMessage} />);
    expect(screen.getByText('اليوم')).toBeInTheDocument();
  });

  it('renders the reply quote with the right speaker label', () => {
    const reply = { senderId: 'me', body: 'الأصلية', deletedAt: null };
    const { rerender } = render(<ChatMessageRow {...baseProps} message={{ ...baseMessage, replyToMessage: reply }} />);
    expect(screen.getByText('أنت')).toBeInTheDocument();
    expect(screen.getByText('الأصلية')).toBeInTheDocument();
    rerender(<ChatMessageRow {...baseProps} isMine={false} message={{ ...baseMessage, replyToMessage: { ...reply, senderId: 'other' } }} />);
    expect(screen.getByText('أنت')).toBeInTheDocument();
  });

  it('shows a generic reply marker when only the reply id survives', () => {
    render(<ChatMessageRow {...baseProps} message={{ ...baseMessage, replyToMessageId: 'gone-1' }} />);
    expect(screen.getByText('رد على رسالة')).toBeInTheDocument();
  });

  it('toggles a reaction from its chip', async () => {
    const user = setupUser();
    const onToggleReaction = vi.fn();
    const message = { ...baseMessage, reactions: [{ emoji: '👍', count: 3, reactedByMe: false }] };
    render(<ChatMessageRow {...baseProps} onToggleReaction={onToggleReaction} message={message} />);
    await user.click(screen.getByRole('button', { name: '👍 3 تفاعل' }));
    expect(onToggleReaction).toHaveBeenCalledWith({ messageId: 'm1', emoji: '👍', active: true });
  });

  it('explains failed and cancelled states under the bubble', () => {
    const { rerender } = render(<ChatMessageRow {...baseProps} message={{ ...baseMessage, clientStatus: 'failed', lastError: { status: 500 } }} />);
    expect(screen.getByText('سبب الفشل')).toBeInTheDocument();
    rerender(<ChatMessageRow {...baseProps} message={{ ...baseMessage, clientStatus: 'cancelled' }} />);
    expect(screen.getByText('الإرسال ملغى — المحتوى محفوظ')).toBeInTheDocument();
  });

  it('treats the 📷 placeholder body as image-only', () => {
    const { container } = render(
      <ChatMessageRow {...baseProps} message={{ ...baseMessage, body: '📷', imageUrl: 'https://x/a.jpg' }} />,
    );
    expect(container.querySelector('[data-message-id="m1"]')).toBeInTheDocument();
    expect(screen.getByTestId('media')).toHaveAttribute('data-body', '📷');
  });
});
