/**
 * Unit tests for MessageMediaGallery.
 * Place under: frontend/__tests__/components/MessageMediaGallery.test.tsx
 * Run: npx vitest run __tests__/components/MessageMediaGallery.test.tsx
 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: any) => sel({ user: { id: 'u1' } }),
  selectUser: (s: any) => s.user,
}));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
vi.mock('@/lib/conversationMediaStore', () => ({
  getConversationMediaBlob: vi.fn().mockResolvedValue(null),
  getOrCacheConversationMediaBlob: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/cloudinary', () => ({
  getThumbnailUrl: (u: string) => `thumb:${u}`,
}));
vi.mock('@/components/shared/ui/SafeImg', () => ({
  SafeImg: ({ src, alt }: any) => <span data-testid="safe-img" data-src={src} aria-label={alt} />,
}));
vi.mock('@/components/shared/filters/FilterChipGroup', () => ({
  FilterChipGroup: ({ options, onChange }: any) => (
    <div>
      {options.map((o: any) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  ),
}));
vi.mock('@/components/messages/VoiceMessagePlayer', () => ({
  VoiceMessagePlayer: ({ src }: any) => <span data-testid="voice-player" data-src={src} />,
}));
vi.mock('@/components/messages/MediaDownloadButton', () => ({
  MediaDownloadButton: ({ label }: any) => <button type="button">{label}</button>,
}));
const mockViewer = vi.fn();
vi.mock('@/components/messages/MessageImageViewer', () => ({
  MessageImageViewer: (props: any) => {
    mockViewer(props);
    return props.open ? <div data-testid="viewer" /> : null;
  },
}));

import { MessageMediaGallery } from '@/components/messages/MessageMediaGallery';

const base = {
  conversationId: 'conv-1', senderId: 'u2', body: '', fileName: null, fileMimeType: null,
  fileSize: null, readAt: null, deletedAt: null, createdAt: '2026-01-01T00:00:00Z',
};
const imageMsg = { ...base, id: 'm1', imageUrl: 'https://cdn.example.com/a.jpg', audioUrl: null, fileUrl: null } as any;
const audioMsg = { ...base, id: 'm2', imageUrl: null, audioUrl: 'https://cdn.example.com/a.webm', fileUrl: null } as any;
const fileMsg = { ...base, id: 'm3', imageUrl: null, audioUrl: null, fileUrl: 'https://cdn.example.com/f.pdf', fileName: 'عقد.pdf', fileSize: 2048 } as any;

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('empty states', () => {
  it('shows the loading note while loading with no items', () => {
    render(<MessageMediaGallery items={[]} loading conversationId="conv-1" />);
    expect(screen.getByText('جارٍ تحميل الوسائط…')).toBeInTheDocument();
  });

  it('shows the empty notice when there is no media', () => {
    render(<MessageMediaGallery items={[]} conversationId="conv-1" />);
    expect(screen.getByText(/لا توجد صور أو تسجيلات أو ملفات/)).toBeInTheDocument();
  });
});

describe('rendering and filtering', () => {
  it('renders image, audio and file cards with formatted size', () => {
    render(<MessageMediaGallery items={[imageMsg, audioMsg, fileMsg]} conversationId="conv-1" />);
    expect(screen.getByLabelText('معاينة صورة')).toBeInTheDocument();
    expect(screen.getByText('تسجيل صوتي')).toBeInTheDocument();
    expect(screen.getByText('عقد.pdf')).toBeInTheDocument();
    expect(screen.getByText('2 KB')).toBeInTheDocument();
  });

  it('filters by kind and shows the per-kind empty note', async () => {
    const user = setupUser();
    render(<MessageMediaGallery items={[imageMsg]} conversationId="conv-1" />);
    await user.click(screen.getByRole('button', { name: /الصوت/ }));
    expect(screen.getByText('لا توجد وسائط من هذا النوع.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /الصور/ }));
    expect(screen.getByLabelText('معاينة صورة')).toBeInTheDocument();
  });

  it('shows per-kind counts in the chips', () => {
    render(<MessageMediaGallery items={[imageMsg, audioMsg, fileMsg]} conversationId="conv-1" />);
    expect(screen.getByRole('button', { name: /الكل/ })).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: /الملفات/ })).toHaveTextContent('1');
  });

  it('opens the image viewer at the clicked image', async () => {
    const user = setupUser();
    render(<MessageMediaGallery items={[imageMsg, audioMsg]} conversationId="conv-1" />);
    await user.click(screen.getByLabelText('معاينة صورة'));
    expect(screen.getByTestId('viewer')).toBeInTheDocument();
    const last = mockViewer.mock.calls.at(-1)?.[0];
    expect(last.open).toBe(true);
    expect(last.images).toEqual([{ id: 'm1', imageUrl: 'https://cdn.example.com/a.jpg', alt: 'صورة من المحادثة' }]);
  });
});

describe('queued items', () => {
  const queuedEntry = {
    queueId: 7, queuedAt: 1000, body: '',
    attachment: { kind: 'audio', name: 'voice.webm', mimeType: 'audio/webm', size: 100, blob: new Blob(['x']) },
  } as any;

  it('shows queued audio as pending and builds a blob URL for it', () => {
    render(<MessageMediaGallery items={[]} queuedItems={[queuedEntry]} conversationId="conv-1" />);
    expect(screen.getByText('تسجيل صوتي — بانتظار الإرسال')).toBeInTheDocument();
    expect(URL.createObjectURL).toHaveBeenCalled();
  });
});
