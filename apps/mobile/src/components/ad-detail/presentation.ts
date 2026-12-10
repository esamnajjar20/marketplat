export function getGalleryIndex(images: readonly string[], selectedUri: string | undefined) {
  if (!images.length) return -1;
  return Math.max(0, images.findIndex((uri) => uri === selectedUri));
}

export function galleryStepForSwipe(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < 42 || Math.abs(dx) <= Math.abs(dy) * 1.25) return 0;
  // RTL: the next picture enters from the left as the current picture moves right.
  return dx > 0 ? 1 : -1;
}

export function stepGalleryIndex(current: number, step: number, count: number) {
  return count === 0 ? -1 : Math.min(count - 1, Math.max(0, current + step));
}

export function getSellerRating(average: unknown, total: unknown) {
  // Prisma Decimal arrives as a JSON string from the public detail endpoint.
  const score = typeof average === 'string' && /^\d+(?:\.\d+)?$/.test(average) ? Number(average) : average;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 1 || score > 5) return null;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0) return null;
  return { average: score, total };
}

export function getAdFooterAction(isOwner: boolean, hasSeller: boolean) {
  return isOwner ? 'edit' : hasSeller ? 'message' : null;
}
