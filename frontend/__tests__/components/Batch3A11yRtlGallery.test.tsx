import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MessageImageViewer } from '@/components/messages/MessageImageViewer';
import { AdDetailLightbox } from '@/components/ads/AdDetailLightbox';
import { TabsBar } from '@/components/shared/ui/TabsBar';

vi.mock('@/components/shared/ui/Dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('@/components/messages/MediaDownloadButton', () => ({
  MediaDownloadButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

vi.mock('@/components/shared/detail/ZoomableDetailImage', () => ({
  ZoomableDetailImage: ({ alt }: { alt?: string }) => <span data-testid="zoomable">{alt}</span>,
}));

const images = [1, 2, 3].map((n) => ({
  id: `img-${n}`,
  imageUrl: `https://res.cloudinary.com/example/image/upload/chat/photo-${n}.jpg`,
  alt: `صورة ${n}`,
}));

describe('MessageImageViewer RTL navigation', () => {
  it('moves to the next image with ArrowLeft and the previous with ArrowRight (RTL convention)', () => {
    render(
      <MessageImageViewer images={images} conversationId="c1" initialIndex={1} open onOpenChange={vi.fn()} />,
    );

    expect(screen.getByLabelText('الصورة 2 من 3')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByLabelText('الصورة 3 من 3')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByLabelText('الصورة 2 من 3')).toBeInTheDocument();
  });

  it('points the previous chevron toward the start edge and the next chevron toward the end edge', () => {
    render(
      <MessageImageViewer images={images} conversationId="c1" initialIndex={1} open onOpenChange={vi.fn()} />,
    );

    const prev = screen.getByRole('button', { name: 'الصورة السابقة' });
    const next = screen.getByRole('button', { name: 'الصورة التالية' });
    expect(prev.querySelector('svg.lucide-chevron-right')).not.toBeNull();
    expect(next.querySelector('svg.lucide-chevron-left')).not.toBeNull();
  });
});

describe('AdDetailLightbox RTL keyboard navigation', () => {
  it('moves to the next image with ArrowLeft and the previous with ArrowRight (RTL convention)', () => {
    const onNext = vi.fn();
    const onPrev = vi.fn();
    render(
      <AdDetailLightbox
        images={['a.jpg', 'b.jpg', 'c.jpg']}
        currentIdx={1}
        adTitle="إعلان تجريبي"
        onClose={vi.fn()}
        onNext={onNext}
        onPrev={onPrev}
      />,
    );

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onPrev).toHaveBeenCalledTimes(1);
  });
});

describe('TabsBar roving tabindex', () => {
  it('keeps an enabled tab in the tab order when the selected tab is disabled', () => {
    const options = [
      { value: 'one', label: 'الأول' },
      { value: 'two', label: 'الثاني', disabled: true },
      { value: 'three', label: 'الثالث' },
    ] as const;
    render(<TabsBar value="two" onChange={vi.fn()} options={options} ariaLabel="الخطوات" />);

    const enabled = [screen.getByRole('tab', { name: 'الأول' }), screen.getByRole('tab', { name: 'الثالث' })];
    // At least one tab must stay keyboard-focusable, otherwise the whole
    // tablist is unreachable (WCAG 2.1.1) whenever the selected tab is disabled.
    expect(enabled.some((tab) => tab.getAttribute('tabindex') === '0')).toBe(true);
  });
});
