/** Arabic plural for the offers counter on request cards (1, 2, 3-10, 11+). */
export function formatRequestOffers(count: number): string {
  if (count === 0) return 'لا عروض';
  if (count === 1) return 'عرض واحد';
  if (count === 2) return 'عرضان';
  if (count >= 3 && count <= 10) return `${count} عروض`;
  return `${count} عرضًا`;
}
