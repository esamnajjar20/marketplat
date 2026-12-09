/** يضع تصنيف «أخرى» (slug = other) في آخر القائمة مع الحفاظ على ترتيب الباقي. */
export function otherLast<T extends { slug?: string | null }>(items: T[]): T[] {
  const isOther = (item: T) => item.slug === 'other';
  return [...items.filter((item) => !isOther(item)), ...items.filter(isOther)];
}
