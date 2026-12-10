/**
 * Ad image slot accounting for the ad editor screen.
 *
 * The API caps an ad at MAX_IMAGES_PER_ENTITY (10) images in total: in edit
 * mode the cap covers the already-published images plus any newly picked
 * ones (ads.service.ts addImages). The picker must therefore count both
 * lists, or the user can select images the server will reject on save.
 */
export const MAX_AD_IMAGES = 10;

const clampCount = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Remaining image slots given published and newly-picked image counts. */
export function remainingAdImageSlots(
  existingCount: number,
  newCount: number,
  max: number = MAX_AD_IMAGES,
): number {
  return Math.max(0, max - clampCount(existingCount) - clampCount(newCount));
}

/** Total images an ad may hold, used to cap the local new-images list. */
export function adImageTotalCap(existingCount: number, max: number = MAX_AD_IMAGES): number {
  return Math.max(0, max - clampCount(existingCount));
}
