import type { Href } from 'expo-router';
import type { SearchResult } from '@/features/discovery/discovery.api';

/** خيارات وأنواع وأدوات مسار شاشة البحث (مفصولة عن app/search.tsx لتقليل حجمها). */
export const types = [
  { label: 'الكل', value: 'all' },
  { label: 'إعلانات', value: 'ads' },
  { label: 'منتجات', value: 'products' },
  { label: 'متاجر', value: 'stores' },
  { label: 'خدمات', value: 'services' },
] as const;

export const conditions = [
  { label: 'كل الحالات', value: '' },
  { label: 'جديد', value: 'NEW' },
  { label: 'مستعمل', value: 'USED' },
  { label: 'مجدد', value: 'REFURBISHED' },
] as const;

export const sorts = [
  { label: 'الأكثر صلة', value: 'relevance' },
  { label: 'الأحدث', value: 'newest' },
  { label: 'الأعلى تقييمًا', value: 'rating' },
  { label: 'الأكثر مشاهدة', value: 'views' },
  { label: 'السعر الأقل', value: 'price_asc' },
  { label: 'السعر الأعلى', value: 'price_desc' },
] as const;

export function firstParam(value?: string | string[]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function routeFor(item: SearchResult): Href {
  switch (item.type) {
    case 'ad':
      return { pathname: '/ads/[id]', params: { id: item.id } };
    case 'product':
      return { pathname: '/products/[id]', params: { id: item.id } };
    case 'store':
      return { pathname: '/stores/[id]', params: { id: item.id } };
    case 'service':
      return { pathname: '/services/[id]', params: { id: item.id } };
  }
}

export function typeLabel(t: SearchResult['type']): string {
  switch (t) {
    case 'ad':
      return 'إعلان';
    case 'product':
      return 'منتج';
    case 'store':
      return 'متجر';
    case 'service':
      return 'خدمة';
  }
}

export type SearchCategoryOption = { id: string; name: string; nameAr?: string | null };

export type SearchFilters = {
  query: string;
  type: (typeof types)[number]['value'];
  sort: (typeof sorts)[number]['value'];
  city: string;
  categoryId: string;
  minPrice: string;
  maxPrice: string;
  condition: (typeof conditions)[number]['value'];
};
