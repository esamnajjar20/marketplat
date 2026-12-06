/**
 * Unit tests for RecordingTimer, MessageQueuedActions and MediaDownloadButton.
 * Place under: frontend/__tests__/components/MessageUtilities.test.tsx
 * Run: npx vitest run __tests__/components/MessageUtilities.test.tsx
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('sonner', () => ({ toast: { message: vi.fn(), success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/conflictClassifier', () => ({ classifyHttpConflict: vi.fn(() => ({ isTerminal: false, message: '' })) }));
vi.mock('@/api/conversations.api', () => ({ conversationsApi: { downloadMedia: vi.fn() } }));
vi.mock('@/components/ui/spinner', () => ({ Spinner: () => <span data-testid="spinner" /> }));

import { RecordingTimer } from '@/components/messages/RecordingTimer';
import { MessageQueuedActions } from '@/components/messages/MessageQueuedActions';
import { MediaDownloadButton, downloadConversationMedia } from '@/components/messages/MediaDownloadButton';
import { classifyHttpConflict } from '@/lib/conflictClassifier';
import { conversationsApi } from '@/api/conversations.api';
import { toast } from 'sonner';

describe('RecordingTimer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts at zero and resets when stopped', () => {
    const { rerender } = render(<RecordingTimer startedAt={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('0:00');
    rerender(<RecordingTimer startedAt={Date.now()} />);
    act(() => { vi.advanceTimersByTime(65_000); });
    expect(screen.getByRole('status')).toHaveTextContent('1:05');
    rerender(<RecordingTimer startedAt={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('0:00');
  });

  it('never shows negative time for a future start', () => {
    render(<RecordingTimer startedAt={Date.now() + 5000} />);
    expect(screen.getByRole('status')).toHaveTextContent('0:00');
  });
});

describe('MessageQueuedActions', () => {
  const base = {
    message: { clientStatus: 'failed', queueId: 9, lastError: null } as any,
    isRetrying: false,
    retryBlocked: false,
    onRetryQueued: vi.fn(),
    onDiscardQueued: vi.fn(),
    onCancelQueued: vi.fn(),
    onEditQueued: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (classifyHttpConflict as ReturnType<typeof vi.fn>).mockReturnValue({ isTerminal: false, message: '' });
  });

  it('renders nothing for a sent message or one without a queue id', () => {
    const { container, rerender } = render(<MessageQueuedActions {...base} message={{ ...base.message, clientStatus: 'sent' }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<MessageQueuedActions {...base} message={{ ...base.message, queueId: null }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('retries and edits a failed message', async () => {
    const user = setupUser();
    render(<MessageQueuedActions {...base} />);
    await user.click(screen.getByRole('button', { name: /إعادة الإرسال/ }));
    expect(base.onRetryQueued).toHaveBeenCalledWith(9);
    await user.click(screen.getByRole('button', { name: 'تعديل' }));
    expect(base.onEditQueued).toHaveBeenCalledWith(base.message);
  });

  it('cancels a failed message with a toast, and discards a cancelled one', async () => {
    const user = setupUser();
    const { rerender } = render(<MessageQueuedActions {...base} />);
    await user.click(screen.getByRole('button', { name: 'إلغاء الإرسال' }));
    expect(base.onCancelQueued).toHaveBeenCalledWith(9);
    expect(toast.message).toHaveBeenCalled();
    rerender(<MessageQueuedActions {...base} message={{ ...base.message, clientStatus: 'cancelled' }} />);
    expect(screen.queryByRole('button', { name: 'إلغاء الإرسال' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'حذف نهائي' }));
    expect(base.onDiscardQueued).toHaveBeenCalledWith(9);
  });

  it('disables retry while retrying, blocked, or on a terminal conflict', () => {
    const { rerender } = render(<MessageQueuedActions {...base} isRetrying />);
    expect(screen.getByRole('button', { name: /إعادة الإرسال/ })).toBeDisabled();
    rerender(<MessageQueuedActions {...base} retryBlocked />);
    expect(screen.getByRole('button', { name: /إعادة الإرسال/ })).toBeDisabled();
    (classifyHttpConflict as ReturnType<typeof vi.fn>).mockReturnValue({ isTerminal: true, message: 'انتهت الصلاحية' });
    rerender(<MessageQueuedActions {...base} />);
    expect(screen.getByRole('button', { name: /إعادة الإرسال/ })).toBeDisabled();
  });
});

describe('MediaDownloadButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:media');
    URL.revokeObjectURL = vi.fn();
  });

  it('downloads with the mime-derived extension and toasts success', async () => {
    const user = setupUser();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    (conversationsApi.downloadMedia as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: new Blob(['x'], { type: 'audio/webm' }),
    });
    render(<MediaDownloadButton conversationId="c1" messageId="m1" kind="audio" label="تحميل التسجيل" />);
    await user.click(screen.getByRole('button', { name: 'تحميل التسجيل' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('بدأ تحميل الملف'));
    expect(conversationsApi.downloadMedia).toHaveBeenCalledWith('c1', 'm1', 'audio');
    clickSpy.mockRestore();
  });

  it('derives fallback file names per kind', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      (clickSpy as any).lastDownload = this.download;
    });
    (conversationsApi.downloadMedia as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: new Blob(['x'], { type: 'application/pdf' }),
    });
    await downloadConversationMedia('c1', 'm9', 'file');
    expect((clickSpy as any).lastDownload).toBe('attachment-m9.pdf');
    await downloadConversationMedia('c1', 'm9', 'file', 'عقد.pdf');
    expect((clickSpy as any).lastDownload).toBe('عقد.pdf');
    clickSpy.mockRestore();
  });

  it('rejects empty downloads and toasts an error', async () => {
    const user = setupUser();
    (conversationsApi.downloadMedia as ReturnType<typeof vi.fn>).mockResolvedValue({ data: new Blob([]) });
    render(<MediaDownloadButton conversationId="c1" messageId="m1" kind="file" />);
    await user.click(screen.getByRole('button', { name: 'تحميل الملف' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });
});
