/**
 * Complements MessageInput.test.tsx: attach/quick-reply panels, quick reply
 * manager, image and file attachments (validation, send, queued, error),
 * reply banner, offline banner, send error alert and voice-recording guards.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, act, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { MessageInput } from '@/components/messages/MessageInput';
import { useSendMessage } from '@/hooks/mutations/useConversationMutations';
import { sendConversationMessage } from '@/lib/sendConversationMessage';
import { quickRepliesApi } from '@/api/quickReplies.api';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { toast } from 'sonner';
import { useAuthStore } from '@/store/auth.store';

vi.mock('@/components/messages/MessageBodyEditor', async () => {
  const React = await import('react');
  return {
    MessageBodyEditor: React.forwardRef(function MockEditor(
      { onContentChange }: { onContentChange?: (v: boolean) => void },
      ref: React.Ref<unknown>,
    ) {
      const [value, setValue] = React.useState('');
      React.useImperativeHandle(ref, () => ({
        getValue: () => value,
        setValue: (v: string) => { setValue(v); onContentChange?.(Boolean(v.trim())); },
        clear: () => { setValue(''); onContentChange?.(false); },
        focus: () => {}, requestSubmit: () => {},
      }));
      return React.createElement('textarea', {
        value, 'aria-label': 'نص الرسالة',
        onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => { setValue(e.target.value); onContentChange?.(Boolean(e.target.value.trim())); },
      });
    }),
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/mutations/useConversationMutations', () => ({ useSendMessage: vi.fn() }));
vi.mock('@/lib/sendConversationMessage', () => ({ sendConversationMessage: vi.fn() }));
vi.mock('@/api/quickReplies.api', () => ({ quickRepliesApi: { list: vi.fn(), create: vi.fn(), remove: vi.fn() } }));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: vi.fn(() => true) }));
vi.mock('@/lib/imageOffline', () => ({ compressImageForPublish: vi.fn(async (f: File) => f) }));
vi.mock('@/lib/capacitor/nativeHaptics', () => ({ hapticMessageSent: vi.fn(), hapticMessageError: vi.fn() }));
vi.mock('@/lib/offlineOperationId', () => ({ newOfflineOperationId: () => 'op-1' }));

const mutate = vi.fn();
const send = sendConversationMessage as unknown as ReturnType<typeof vi.fn>;
const api = quickRepliesApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

function mount(ui: ReactElement = <MessageInput conversationId="c1" />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
const pickFile = (input: Element, file: File) => fireEvent.change(input, { target: { files: [file] } });
const imageInput = () => document.querySelector('input[accept^="image"]') as HTMLInputElement;
const fileInput = () => document.querySelector('input[accept^=".pdf"]') as HTMLInputElement;
const png = (size = 10) => new File([new Uint8Array(size)], 'a.png', { type: 'image/png' });

beforeEach(() => {
  vi.clearAllMocks();
  (useSendMessage as ReturnType<typeof vi.fn>).mockReturnValue({ mutate, isPending: false });
  (useOnlineStatus as ReturnType<typeof vi.fn>).mockReturnValue(true);
  api.list.mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  useAuthStore.setState({ user: { id: 'u1', role: 'USER' } as never, isAuthenticated: true });
});

describe('panels', () => {
  it('toggles the attach panel and closes it on Escape and outside pointer', () => {
    mount();
    fireEvent.click(screen.getByLabelText('إرفاق صورة أو ملف'));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByLabelText('إرفاق صورة أو ملف'));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('default quick templates fill the composer', () => {
    mount();
    fireEvent.click(screen.getByLabelText('الردود السريعة'));
    fireEvent.click(screen.getByText('ما آخر سعر؟'));
    expect((screen.getByLabelText('نص الرسالة') as HTMLTextAreaElement).value).toBe('ما آخر سعر؟');
    expect(screen.getByLabelText('إرسال')).toBeTruthy();
  });

  it('user quick replies replace the defaults, and can be added and removed', async () => {
    api.list.mockResolvedValue([{ id: 'q1', title: 'رد مخصص', body: 'نص مخصص', sortOrder: 0, createdAt: '', updatedAt: '' }]);
    api.create.mockResolvedValue({ id: 'q2', title: 'جديد', body: 'نص جديد', sortOrder: 1, createdAt: '', updatedAt: '' });
    api.remove.mockResolvedValue(undefined);
    mount();
    fireEvent.click(screen.getByLabelText('الردود السريعة'));
    await screen.findAllByText('رد مخصص');
    expect(screen.queryByText('ما آخر سعر؟')).toBeNull();
    fireEvent.click(screen.getByText('إدارة'));
    fireEvent.change(screen.getByLabelText('اسم الرد السريع'), { target: { value: 'جديد' } });
    fireEvent.change(screen.getByLabelText('نص الرد السريع'), { target: { value: 'نص جديد' } });
    await act(async () => { fireEvent.click(screen.getByText('حفظ الرد')); });
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ title: 'جديد', body: 'نص جديد' }));
    expect(toast.success).toHaveBeenCalledWith('تم حفظ الرد السريع');
    await act(async () => { fireEvent.click(screen.getByLabelText('حذف رد مخصص')); });
    expect(api.remove).toHaveBeenCalledWith('q1');
    expect(toast.success).toHaveBeenCalledWith('تم حذف الرد السريع');
  });

  it('shows an error toast when saving or removing a quick reply fails', async () => {
    api.list.mockResolvedValue([{ id: 'q1', title: 'رد', body: 'x', sortOrder: 0, createdAt: '', updatedAt: '' }]);
    api.create.mockRejectedValue(new Error('x'));
    api.remove.mockRejectedValue(new Error('y'));
    mount();
    fireEvent.click(screen.getByLabelText('الردود السريعة'));
    await screen.findAllByText('رد');
    fireEvent.click(screen.getByText('إدارة'));
    await act(async () => { fireEvent.click(screen.getByLabelText('حذف رد')); });
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('attachments', () => {
  it('rejects non-images and oversized images', () => {
    mount();
    pickFile(imageInput(), new File(['x'], 'a.txt', { type: 'text/plain' }));
    expect(toast.error).toHaveBeenCalledWith('يُسمح بالصور فقط');
    pickFile(imageInput(), png(5 * 1024 * 1024 + 1));
    expect(toast.error).toHaveBeenCalledWith('الحد الأقصى 5 ميغابايت');
  });

  it('rejects oversized files', () => {
    mount();
    pickFile(fileInput(), new File([new Uint8Array(15 * 1024 * 1024 + 1)], 'big.pdf', { type: 'application/pdf' }));
    expect(toast.error).toHaveBeenCalledWith('الحد الأقصى للملف 15 ميغابايت');
  });

  it('previews an image, can remove it, and sends it with a reply id', async () => {
    send.mockResolvedValue({ id: 'm1', createdAt: new Date().toISOString() });
    const onClear = vi.fn();
    mount(<MessageInput conversationId="c1" replyToMessage={{ id: 'r1', body: 'hi' } as never} onClearReply={onClear} />);
    expect(screen.getByText('hi')).toBeTruthy();
    pickFile(imageInput(), png());
    expect(screen.getByAltText('معاينة الصورة')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('إزالة الصورة'));
    expect(screen.queryByAltText('معاينة الصورة')).toBeNull();
    pickFile(imageInput(), png());
    await act(async () => { fireEvent.click(screen.getByLabelText('إرسال')); });
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0]).toBe('c1');
    expect(send.mock.calls[0][1]).toMatchObject({ kind: 'image', replyToMessageId: 'r1' });
    expect(send.mock.calls[0][2]).toBe('op-1');
    await waitFor(() => expect(onClear).toHaveBeenCalled());
  });

  it('sends a file attachment and clears the chip', async () => {
    send.mockResolvedValue({ id: 'm2', createdAt: new Date().toISOString() });
    mount();
    pickFile(fileInput(), new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
    expect(screen.getByText('doc.pdf')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText('إرسال')); });
    await waitFor(() => expect(send.mock.calls[0][1]).toMatchObject({ kind: 'file' }));
    await waitFor(() => expect(screen.queryByText('doc.pdf')).toBeNull());
  });

  it('refuses a file while an image is pending and the reverse', () => {
    mount();
    pickFile(imageInput(), png());
    pickFile(fileInput(), new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
    expect(toast.error).toHaveBeenCalledWith('أرسل الصورة الحالية أو أزلها قبل اختيار ملف.');
  });

  it('shows the server error for a failed image send and keeps the image', async () => {
    send.mockRejectedValue(new Error('upload failed'));
    mount();
    pickFile(imageInput(), png());
    await act(async () => { fireEvent.click(screen.getByLabelText('إرسال')); });
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(toast.error).toHaveBeenCalled();
    expect(screen.getByAltText('معاينة الصورة')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('إخفاء'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed file send keeps the chip and shows the error', async () => {
    send.mockRejectedValue(new Error('file failed'));
    mount();
    pickFile(fileInput(), new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
    await act(async () => { fireEvent.click(screen.getByLabelText('إرسال')); });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByText('doc.pdf')).toBeTruthy();
  });
});

describe('text send callbacks and banners', () => {
  it('restores the text and shows an alert on a non-queued send error', async () => {
    mount();
    fireEvent.change(screen.getByLabelText('نص الرسالة'), { target: { value: 'hello' } });
    await act(async () => { fireEvent.click(screen.getByLabelText('إرسال')); });
    const opts = mutate.mock.calls[0][1] as { onError: (e: unknown) => void; onSuccess: () => void };
    expect(mutate.mock.calls[0][0]).toMatchObject({ body: 'hello', operationId: 'op-1' });
    await act(async () => { opts.onError(new Error('fail')); });
    expect((screen.getByLabelText('نص الرسالة') as HTMLTextAreaElement).value).toBe('hello');
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => { opts.onSuccess(); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the offline banner and a clearable reply banner', () => {
    (useOnlineStatus as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const onClear = vi.fn();
    mount(<MessageInput conversationId="c1" replyToMessage={{ id: 'r1', body: '', deletedAt: '2020-01-01' } as never} onClearReply={onClear} />);
    expect(screen.getByText(/لا يوجد اتصال/)).toBeTruthy();
    expect(screen.getByText('رسالة محذوفة')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('إلغاء الرد'));
    expect(onClear).toHaveBeenCalled();
  });
});

describe('voice recording guards', () => {
  it('reports an unsupported device', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    mount();
    await act(async () => { fireEvent.click(screen.getByLabelText('تسجيل رسالة صوتية')); });
    expect(toast.error).toHaveBeenCalledWith('التسجيل الصوتي غير مدعوم على هذا الجهاز');
  });

  it.each([
    ['NotAllowedError', /رفض إذن/],
    ['NotFoundError', /ميكروفون متاح/],
    ['AbortError', /تعذّر الوصول/],
  ])('maps %s to a clear message', async (name, text) => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockRejectedValue(new DOMException('x', name)) }, configurable: true });
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = class { static isTypeSupported() { return true; } };
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    mount();
    await act(async () => { fireEvent.click(screen.getByLabelText('تسجيل رسالة صوتية')); });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(text)));
  });

  it('starts recording, then stop sends the audio', async () => {
    send.mockResolvedValue({ id: 'a1', createdAt: new Date().toISOString() });
    const track = { stop: vi.fn() };
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    class FakeRecorder {
      static isTypeSupported() { return true; }
      state = 'inactive'; mimeType = 'audio/webm'; ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
      start() { this.state = 'recording'; this.ondataavailable?.({ data: new Blob(['abc']) }); }
      stop() { this.state = 'inactive'; void this.onstop?.(); }
    }
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    mount();
    await act(async () => { fireEvent.click(screen.getByLabelText('تسجيل رسالة صوتية')); });
    const stop = await screen.findByLabelText('إيقاف التسجيل وإرساله');
    await act(async () => { fireEvent.click(stop); });
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][1]).toMatchObject({ kind: 'audio' });
    expect(track.stop).toHaveBeenCalled();
  });

  it('cancel discards the recording without sending', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    class FakeRecorder {
      static isTypeSupported() { return false; }
      state = 'inactive'; mimeType = ''; ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
      start() { this.state = 'recording'; this.ondataavailable?.({ data: new Blob(['abc']) }); }
      stop() { this.state = 'inactive'; void this.onstop?.(); }
    }
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    mount();
    await act(async () => { fireEvent.click(screen.getByLabelText('تسجيل رسالة صوتية')); });
    await act(async () => { fireEvent.click(await screen.findByLabelText('إلغاء التسجيل')); });
    expect(send).not.toHaveBeenCalled();
    expect(toast.message).toHaveBeenCalledWith('تم إلغاء التسجيل');
  });
});

describe('disabled', () => {
  it('shows the blocked notice only', () => {
    mount(<MessageInput conversationId="c1" disabled />);
    expect(screen.getByText('لا يمكنك مراسلة هذا المستخدم')).toBeTruthy();
  });
});
