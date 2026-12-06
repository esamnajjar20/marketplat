/**
 * Unit tests for ServiceListingGallery.
 * Place under: frontend/__tests__/components/ServiceListingGallery.test.tsx
 * Run: npx vitest run __tests__/components/ServiceListingGallery.test.tsx
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/shared/ui/SafeImage', () => ({
  SafeImage: ({ alt }: any) => <span data-testid="thumb" aria-label={alt} />,
}));
vi.mock('@/components/shared/detail/ProgressiveDetailImage', () => ({
  ProgressiveDetailImage: ({ alt, src }: any) => <span data-testid="main-image" data-src={src} aria-label={alt} />,
}));
vi.mock('@/lib/cloudinary', () => ({
  getDetailImageUrl: (u: string) => `detail:${u}`,
  getThumbnailUrl: (u: string) => `thumb:${u}`,
  PLACEHOLDER_SVG: 'placeholder.svg',
}));
vi.mock('@/components/shared/ui/Dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div data-testid="lightbox">{children}</div> : null),
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => (props: any) => <div data-testid="zoomable" data-src={props.src} />,
}));

import { ServiceListingGallery } from '@/components/services/ServiceListingGallery';

const images = ['a.jpg', 'b.jpg', 'c.jpg'];

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('empty and single image', () => {
  it('shows the no-images notice when the list is empty', () => {
    render(<ServiceListingGallery images={[]} title="خدمة" />);
    expect(screen.getByText('لا توجد صور لهذه الخدمة')).toBeInTheDocument();
    expect(screen.queryByLabelText('تكبير الصورة')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('الصورة التالية')).not.toBeInTheDocument();
  });

  it('hides navigation, counter and thumbnails for one image', () => {
    render(<ServiceListingGallery images={['only.jpg']} title="خدمة" />);
    expect(screen.queryByLabelText('الصورة التالية')).not.toBeInTheDocument();
    expect(screen.queryByText('1 / 1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('thumb')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-image')).toHaveAttribute('data-src', 'detail:only.jpg');
  });
});

describe('multi image navigation', () => {
  it('starts at the first image with السابق disabled', () => {
    render(<ServiceListingGallery images={images} title="خدمة" />);
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('الصورة السابقة')).toBeDisabled();
    expect(screen.getByLabelText('الصورة التالية')).toBeEnabled();
  });

  it('advances and retreats with the arrows, clamped at both ends', async () => {
    const user = setupUser();
    render(<ServiceListingGallery images={images} title="خدمة" />);
    await user.click(screen.getByLabelText('الصورة التالية'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    expect(screen.getByTestId('main-image')).toHaveAttribute('data-src', 'detail:b.jpg');
    await user.click(screen.getByLabelText('الصورة التالية'));
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('الصورة التالية')).toBeDisabled();
    await user.click(screen.getByLabelText('الصورة السابقة'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });

  it('jumps to a thumbnail on click and marks it current', async () => {
    const user = setupUser();
    render(<ServiceListingGallery images={images} title="خدمة" />);
    await user.click(screen.getByLabelText('الصورة 3 من 3'));
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('الصورة 3 من 3')).toHaveAttribute('aria-current', 'true');
  });

  it('swipes right to go back and left to advance, ignoring small drags', () => {
    render(<ServiceListingGallery images={images} title="خدمة" />);
    const shell = screen.getByTestId('service-listing-gallery').firstElementChild as HTMLElement;
    fireEvent.touchStart(shell, { changedTouches: [{ clientX: 200 }] });
    fireEvent.touchEnd(shell, { changedTouches: [{ clientX: 100 }] });
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    fireEvent.touchStart(shell, { changedTouches: [{ clientX: 100 }] });
    fireEvent.touchEnd(shell, { changedTouches: [{ clientX: 210 }] });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    fireEvent.touchStart(shell, { changedTouches: [{ clientX: 100 }] });
    fireEvent.touchEnd(shell, { changedTouches: [{ clientX: 120 }] });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });

  it('resets to the first image and closes the lightbox when images change', async () => {
    const user = setupUser();
    const { rerender } = render(<ServiceListingGallery images={images} title="خدمة" />);
    await user.click(screen.getByLabelText('الصورة التالية'));
    await user.click(screen.getByLabelText('تكبير الصورة'));
    expect(screen.getByTestId('lightbox')).toBeInTheDocument();
    rerender(<ServiceListingGallery images={['x.jpg', 'y.jpg']} title="خدمة" />);
    expect(screen.queryByTestId('lightbox')).not.toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
  });
});

describe('lightbox', () => {
  it('opens on main image click and shows the zoomable image', async () => {
    const user = setupUser();
    render(<ServiceListingGallery images={images} title="خدمة" />);
    expect(screen.queryByTestId('zoomable')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('تكبير الصورة'));
    expect(screen.getByTestId('zoomable')).toHaveAttribute('data-src', 'detail:a.jpg');
  });

  it('closes from the close button', async () => {
    const user = setupUser();
    render(<ServiceListingGallery images={images} title="خدمة" />);
    await user.click(screen.getByLabelText('تكبير الصورة'));
    await user.click(screen.getByLabelText('إغلاق المعرض'));
    expect(screen.queryByTestId('lightbox')).not.toBeInTheDocument();
  });

  it('moves with the keyboard while open (RTL: ArrowLeft advances)', async () => {
    const user = setupUser();
    render(<ServiceListingGallery images={images} title="خدمة" />);
    await user.click(screen.getByLabelText('تكبير الصورة'));
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getAllByText('2 / 3').length).toBeGreaterThan(0);
    expect(screen.getByTestId('zoomable')).toHaveAttribute('data-src', 'detail:b.jpg');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('zoomable')).toHaveAttribute('data-src', 'detail:a.jpg');
  });

  it('ignores keyboard input while the lightbox is closed', () => {
    render(<ServiceListingGallery images={images} title="خدمة" />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });
});
