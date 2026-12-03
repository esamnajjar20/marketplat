import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MessageImageViewer } from '@/components/messages/MessageImageViewer';

vi.mock('@/components/shared/ui/Dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('@/components/messages/MediaDownloadButton', () => ({
  MediaDownloadButton: ({ conversationId, messageId, kind, label }: {
    conversationId: string;
    messageId: string;
    kind: string;
    label: string;
  }) => <button type="button" data-conversation-id={conversationId} data-message-id={messageId} data-kind={kind}>{label}</button>,
}));

const image = {
  id: 'message-image-1',
  imageUrl: 'https://res.cloudinary.com/example/image/upload/chat/photo.jpg',
  alt: 'صورة من المحادثة',
};

describe('MessageImageViewer', () => {
  it('keeps the image inside the in-app viewer and downloads through the conversation API', () => {
    const view = render(
      <MessageImageViewer
        images={[image]}
        conversationId="conversation-1"
        initialIndex={0}
        open
        onOpenChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('img', { name: image.alt })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تنزيل الصورة' })).toHaveAttribute('data-conversation-id', 'conversation-1');
    expect(screen.getByRole('button', { name: 'تنزيل الصورة' })).toHaveAttribute('data-message-id', image.id);
    expect(view.container.querySelector('a[href*="res.cloudinary.com"]')).toBeNull();
  });

  it('falls back to the original Cloudinary asset when its optimized transform fails', () => {
    render(
      <MessageImageViewer
        images={[image]}
        conversationId="conversation-1"
        initialIndex={0}
        open
        onOpenChange={vi.fn()}
      />,
    );

    const preview = screen.getByRole('img', { name: image.alt }) as HTMLImageElement;
    expect(preview.src).not.toBe(image.imageUrl);
    fireEvent.error(preview);
    expect((screen.getByRole('img', { name: image.alt }) as HTMLImageElement).src).toBe(image.imageUrl);
  });
});