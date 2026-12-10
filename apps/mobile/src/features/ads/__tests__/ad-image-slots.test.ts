import { describe, expect, it } from 'vitest';
import { MAX_AD_IMAGES, adImageTotalCap, remainingAdImageSlots } from '../ad-image-slots';

describe('ad image slots (ad editor)', () => {
  it('matches the API cap of 10 images per ad', () => {
    expect(MAX_AD_IMAGES).toBe(10);
  });

  it('in create mode (no published images) allows up to 10 new images', () => {
    expect(remainingAdImageSlots(0, 0)).toBe(10);
    expect(remainingAdImageSlots(0, 9)).toBe(1);
    expect(remainingAdImageSlots(0, 10)).toBe(0);
  });

  it('in edit mode counts published images against the cap', () => {
    // Regression: the picker previously ignored existing images and let the
    // user pick 10 more, which the server then rejected on save.
    expect(remainingAdImageSlots(8, 0)).toBe(2);
    expect(remainingAdImageSlots(8, 2)).toBe(0);
    expect(remainingAdImageSlots(10, 0)).toBe(0);
  });

  it('never returns a negative slot count', () => {
    expect(remainingAdImageSlots(10, 5)).toBe(0);
    expect(remainingAdImageSlots(12, 0)).toBe(0);
  });

  it('caps the combined list at the total allowed for the ad', () => {
    expect(adImageTotalCap(0)).toBe(10);
    expect(adImageTotalCap(7)).toBe(3);
    expect(adImageTotalCap(10)).toBe(0);
  });

  it('treats invalid counts as zero', () => {
    expect(remainingAdImageSlots(Number.NaN, -3)).toBe(10);
    expect(adImageTotalCap(Number.POSITIVE_INFINITY)).toBe(10);
  });
});
