export function savedSearchCategoryLabel(id: string, labels: Record<string, string>) {
  return Object.hasOwn(labels, id) ? labels[id] : 'محدد';
}
