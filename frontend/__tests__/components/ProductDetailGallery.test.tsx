/**
 * Unit tests for ProductDetailGallery.
 * Place under: frontend/__tests__/components/ProductDetailGallery.test.tsx
 * Run: npx vitest run __tests__/components/ProductDetailGallery.test.tsx
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

import { ProductDetailGallery } from '@/components/stores/ProductDetailGallery';

const images = ['a.jpg', 'b.jpg', 'c.jpg'];

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('single image', () => {
  it('hides navigation and counter for one image', () => {
    render(<ProductDetailGallery images={['only.jpg']} title="منتج" discountPercentage={null} />);
    expect(screen.queryByLabelText('الصورة التالية')).not.toBeInTheDocument();
    expect(screen.queryByText('1 / 1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-image')).toHaveAttribute('data-src', 'detail:only.jpg');
  });

  it('shows an explicit empty-image panel when the list is empty (VISUAL-BATCH3-L)', () => {
    render(<ProductDetailGallery images={[]} title="منتج" discountPercentage={null} />);
    expect(screen.queryByTestId('main-image')).not.toBeInTheDocument();
    expect(screen.getByText('لا توجد صورة لهذا المنتج')).toBeInTheDocument();
  });
});

describe('multi image navigation', () => {
  it('shows a discount badge only when a discount exists', () => {
    const { rerender } = render(<ProductDetailGallery images={images} title="منتج" discountPercentage={25} />);
    expect(screen.getByText('خصم 25%')).toBeInTheDocument();
    rerender(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    expect(screen.queryByText(/خصم/)).not.toBeInTheDocument();
  });

  it('starts at the first image with السابق disabled', () => {
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('الصورة السابقة')).toBeDisabled();
    expect(screen.getByLabelText('الصورة التالية')).toBeEnabled();
  });

  it('advances and retreats with the arrows, clamped at both ends', async () => {
    const user = setupUser();
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    await user.click(screen.getByLabelText('الصورة التالية'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    expect(screen.getByTestId('main-image')).toHaveAttribute('data-src', 'detail:b.jpg');
    await user.click(screen.getByLabelText('الصورة التالية'));
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('الصورة التالية')).toBeDisabled();
    await user.click(screen.getByLabelText('الصورة السابقة'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });

  it('jumps to a thumbnail on click', async () => {
    const user = setupUser();
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    await user.click(screen.getByLabelText('صورة 3'));
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    expect(screen.getByLabelText('صورة 3')).toHaveAttribute('aria-current', 'true');
  });

  it('swipes right-to-previous and left-to-next past the 40px threshold', async () => {
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    const frame = screen.getByLabelText('تكبير الصورة').parentElement!;
    // start at image 2 so both directions are possible
    fireEvent.click(screen.getByLabelText('صورة 2'));
    fireEvent.touchStart(frame, { changedTouches: [{ clientX: 200 }] });
    fireEvent.touchEnd(frame, { changedTouches: [{ clientX: 100 }] }); // deltaX = -100 → next
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    fireEvent.touchStart(frame, { changedTouches: [{ clientX: 100 }] });
    fireEvent.touchEnd(frame, { changedTouches: [{ clientX: 200 }] }); // deltaX = +100 → previous
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });

  it('ignores swipes below the 40px threshold', () => {
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    const frame = screen.getByLabelText('تكبير الصورة').parentElement!;
    fireEvent.touchStart(frame, { changedTouches: [{ clientX: 100 }] });
    fireEvent.touchEnd(frame, { changedTouches: [{ clientX: 120 }] });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });
});

describe('lightbox', () => {
  it('opens on تكبير الصورة and closes on إغلاق المعرض', async () => {
    const user = setupUser();
    render(<ProductDetailGallery images={images} title="منتج" discountPercentage={null} />);
    await user.click(screen.getByLabelText('تكبير الصورة'));
    expect(screen.getByText('معرض صور المنتج')).toBeInTheDocument();
    await user.click(screen.getByLabelText('إغلاق المعرض'));
    expect(screen.queryByText('معرض صور المنتج')).not.toBeInTheDocument();
  });
});
