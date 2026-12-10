import { describe, expect, it } from 'vitest';
import { galleryStepForSwipe, getAdFooterAction, getGalleryIndex, getSellerRating, stepGalleryIndex } from '@/components/ad-detail/presentation';

describe('ad photo gallery', () => {
  it('advances to the next picture on a rightward RTL swipe and ignores short or vertical movement', () => {
    expect(galleryStepForSwipe(85, 10)).toBe(1);
    expect(galleryStepForSwipe(-85, 10)).toBe(-1);
    expect(galleryStepForSwipe(20, 2)).toBe(0);
    expect(galleryStepForSwipe(48, 66)).toBe(0);
  });
  it('keeps the selected image when an unrelated image fails and falls back if the selection fails', () => {
    expect(getGalleryIndex(['a', 'b', 'c'], 'c')).toBe(2);
    expect(getGalleryIndex(['a', 'c'], 'c')).toBe(1);
    expect(getGalleryIndex(['a', 'b'], 'c')).toBe(0);
    expect(getGalleryIndex([], 'c')).toBe(-1);
  });
  it('clamps navigation at the boundaries and handles an empty gallery', () => {
    expect(stepGalleryIndex(0, -1, 2)).toBe(0);
    expect(stepGalleryIndex(1, 1, 2)).toBe(1);
    expect(stepGalleryIndex(0, 1, 2)).toBe(1);
    expect(stepGalleryIndex(-1, 1, 0)).toBe(-1);
  });
});

describe('ad seller and action bar', () => {
  it('shows ratings only when both the score and review count are valid', () => {
    expect(getSellerRating(4.7, 12)).toEqual({ average: 4.7, total: 12 });
    expect(getSellerRating('4.70', 12)).toEqual({ average: 4.7, total: 12 });
    expect(getSellerRating('0x5', 12)).toBeNull();
    expect(getSellerRating(0, 0)).toBeNull();
    expect(getSellerRating(Number.NaN, 12)).toBeNull();
    expect(getSellerRating(4.7, undefined)).toBeNull();
    expect(getSellerRating(6, 1)).toBeNull();
  });
  it('offers edit for the owner and message only with a known seller', () => {
    expect(getAdFooterAction(true, true)).toBe('edit');
    expect(getAdFooterAction(false, true)).toBe('message');
    expect(getAdFooterAction(false, false)).toBeNull();
  });
});
