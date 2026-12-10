import type { FavoriteEntityRecord, FavoriteRecord } from '@/features/ads/favorites.api';

export const FAVORITE_TABS = [
  { key: 'ads', label: 'الإعلانات' },
  { key: 'products', label: 'المنتجات' },
  { key: 'stores', label: 'المتاجر' },
  { key: 'services', label: 'الخدمات' },
] as const;

export type FavoriteTab = (typeof FAVORITE_TABS)[number]['key'];
export type FavoriteListItem = FavoriteRecord | FavoriteEntityRecord;

const ENTITY_TABS = { PRODUCT: 'products', STORE: 'stores', SERVICE_LISTING: 'services' } as const;

export function isAdRecord(item: FavoriteListItem): item is FavoriteRecord {
  return 'adId' in item;
}

export function favoriteItemTab(item: FavoriteListItem): FavoriteTab {
  return isAdRecord(item) ? 'ads' : ENTITY_TABS[item.entityType];
}

export function favoriteItemKey(item: FavoriteListItem): string {
  return `${favoriteItemTab(item)}:${isAdRecord(item) ? item.adId : item.entityId}`;
}

const DISCOVERY = {
  ads: {
    path: '/ads',
    label: 'تصفّح الإعلانات',
    title: 'لا إعلانات محفوظة',
    description: 'اضغط القلب على إعلان يعجبك لتجده هنا.',
  },
  products: {
    path: '/products',
    label: 'تصفّح المنتجات',
    title: 'لا منتجات محفوظة',
    description: 'احفظ المنتجات التي تريد الرجوع إليها أو مقارنتها لاحقًا.',
  },
  stores: {
    path: '/stores',
    label: 'تصفّح المتاجر',
    title: 'لا متاجر محفوظة',
    description: 'احفظ متجرًا لتعود إلى منتجاته بسهولة.',
  },
  services: {
    path: '/services',
    label: 'تصفّح الخدمات',
    title: 'لا خدمات محفوظة',
    description: 'احفظ خدمة تهمّك لتجدها في هذا القسم.',
  },
} as const satisfies Record<
  FavoriteTab,
  { path: string; label: string; title: string; description: string }
>;

export function favoriteDiscovery(type: FavoriteTab) {
  return DISCOVERY[type];
}

export function favoriteGridColumns(width: number, fontScale: number): 1 | 2 {
  return width / Math.max(1, fontScale) >= 360 ? 2 : 1;
}
