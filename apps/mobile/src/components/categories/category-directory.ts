import type { PublicCategory } from '@/features/categories/categories.api';

export const CATEGORY_DOMAINS = ['ads', 'products', 'services'] as const;
export type CategoryDomain = (typeof CATEGORY_DOMAINS)[number];
export type CategoryScope = CategoryDomain | 'all';

type CategoryData = {
  id: string;
  name: string;
  nameAr?: string | null;
  slug?: string | null;
  isActive?: boolean;
};

export type DirectoryItem = CategoryData & { parentName?: string; childCount?: number };
export type Directory = Record<CategoryDomain, DirectoryItem[]>;

export function categoryName(category: CategoryData): string {
  return category.nameAr?.trim() || category.name?.trim() || 'تصنيف بدون اسم';
}

function simplify(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06EDـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();
}

export function buildDirectory(
  ads: PublicCategory[],
  products: CategoryData[],
  services: CategoryData[],
): Directory {
  return {
    ads: ads.flatMap((parent) => [
      { ...parent, childCount: parent.children?.length ?? 0 },
      ...(parent.children ?? []).map((child) => ({
        ...child,
        slug: parent.slug,
        parentName: categoryName(parent),
      })),
    ]),
    products: products.filter(
      (item) => item && typeof item.id === 'string' && item.isActive !== false,
    ),
    services: services.filter(
      (item) => item && typeof item.id === 'string' && item.isActive !== false,
    ),
  };
}

export function hasCategoryQuery(query: string): boolean {
  return Boolean(simplify(query));
}

export function selectCategories(items: DirectoryItem[], query: string): DirectoryItem[] {
  const terms = simplify(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return items.filter((item) => !item.parentName);
  return items.filter((item) => {
    const name = simplify(`${categoryName(item)} ${item.name ?? ''}`);
    return terms.every((term) => name.includes(term));
  });
}

export function categoryTargets(scope: CategoryScope): readonly CategoryDomain[] {
  return scope === 'all' ? CATEGORY_DOMAINS : [scope];
}

export function unavailableCategories(
  scope: CategoryScope,
  unavailable: readonly CategoryDomain[],
): CategoryDomain[] {
  return unavailable.filter((domain) => scope === 'all' || domain === scope);
}

export function findAdCategory(tree: PublicCategory[], key: string) {
  const records = tree.flatMap((root) => [
    { category: root, parent: null, children: root.children ?? [] },
    ...(root.children ?? []).map((category) => ({ category, parent: root, children: [] })),
  ]);
  return (
    records.find(({ category }) => category.id === key) ??
    records.find(({ category }) => category.slug === key) ??
    null
  );
}
