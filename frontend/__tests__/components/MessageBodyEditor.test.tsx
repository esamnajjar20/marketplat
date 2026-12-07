/**
 * Unit tests for MessageBodyEditor.
 * Place under: frontend/__tests__/components/MessageBodyEditor.test.tsx
 * Run: npx vitest run __tests__/components/MessageBodyEditor.test.tsx
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { createRef } from 'react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/lib/messageUtils', () => ({
  loadMessageDraft: vi.fn(() => ''),
  saveMessageDraft: vi.fn(),
}));

import { MessageBodyEditor, type MessageBodyEditorHandle } from '@/components/messages/MessageBodyEditor';
import { loadMessageDraft, saveMessageDraft } from '@/lib/messageUtils';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  (loadMessageDraft as ReturnType<typeof vi.fn>).mockReturnValue('');
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(pointer: fine)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as any;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MessageBodyEditor', () => {
  it('loads the saved draft on mount and reports content state', () => {
    (loadMessageDraft as ReturnType<typeof vi.fn>).mockReturnValue('مسودة محفوظة');
    const onContentChange = vi.fn();
    render(<MessageBodyEditor conversationId="c1" onContentChange={onContentChange} />);
    expect(screen.getByLabelText('نص الرسالة')).toHaveValue('مسودة محفوظة');
    expect(onContentChange).toHaveBeenCalledWith(true);
  });

  it('reports typing and saves the draft after a debounce', () => {
    const onContentChange = vi.fn();
    render(<MessageBodyEditor conversationId="c1" onContentChange={onContentChange} />);
    fireEvent.change(screen.getByLabelText('نص الرسالة'), { target: { value: 'أهلًا' } });
    expect(onContentChange).toHaveBeenLastCalledWith(true);
    act(() => { vi.advanceTimersByTime(400); });
    expect(saveMessageDraft).toHaveBeenCalledWith('c1', 'أهلًا');
  });

  it('exposes imperative get/set/clear', () => {
    const ref = createRef<MessageBodyEditorHandle>();
    render(<MessageBodyEditor conversationId="c1" onContentChange={vi.fn()} ref={ref} />);
    act(() => { ref.current!.setValue('نص جديد'); });
    expect(ref.current!.getValue()).toBe('نص جديد');
    act(() => { ref.current!.clear(); });
    expect(ref.current!.getValue()).toBe('');
    expect(screen.getByLabelText('نص الرسالة')).toHaveValue('');
  });

  it('submits the form on Enter for fine pointers and keeps Shift+Enter', () => {
    const requestSubmit = vi.fn();
    render(
      <form onSubmit={(e) => e.preventDefault()}>
        <MessageBodyEditor conversationId="c1" onContentChange={vi.fn()} />
      </form>,
    );
    const textarea = screen.getByLabelText('نص الرسالة');
    vi.spyOn((textarea as HTMLTextAreaElement).form!, 'requestSubmit').mockImplementation(requestSubmit);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
  });

  it('fills from the offline-message-edit event for its conversation only', () => {
    const onContentChange = vi.fn();
    render(<MessageBodyEditor conversationId="c1" onContentChange={onContentChange} />);
    act(() => {
      window.dispatchEvent(new CustomEvent('offline-message-edit', { detail: { conversationId: 'other', body: 'لا' } }));
    });
    expect(screen.getByLabelText('نص الرسالة')).toHaveValue('');
    act(() => {
      window.dispatchEvent(new CustomEvent('offline-message-edit', { detail: { conversationId: 'c1', body: 'عدّل المسودة' } }));
    });
    expect(screen.getByLabelText('نص الرسالة')).toHaveValue('عدّل المسودة');
    expect(onContentChange).toHaveBeenLastCalledWith(true);
  });

  it('shows the counter only near the 2000-character limit', () => {
    const ref = createRef<MessageBodyEditorHandle>();
    render(<MessageBodyEditor conversationId="c1" onContentChange={vi.fn()} ref={ref} />);
    expect(screen.queryByText(/\/2000/)).not.toBeInTheDocument();
    act(() => { ref.current!.setValue('أ'.repeat(1850)); });
    expect(screen.getByText('1850/2000')).toBeInTheDocument();
    act(() => { ref.current!.setValue('أ'.repeat(2000)); });
    expect(screen.getByText('2000/2000')).toHaveClass('text-destructive');
  });
});
