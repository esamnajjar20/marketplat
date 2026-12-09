import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { useOnlineResync } from '@/lib/useOnlineResync';
import { ScrollView, StyleSheet, View } from 'react-native';

import { pushOnce } from '@/lib/navigation';
import { elevation, radius, spacing, typography, ux } from '@/theme/tokens';
import { SectionHeader, SecondaryButton } from '@/components/ui';
import { readPublicCacheEntry, writePublicCache } from '@/storage/public-cache';
import { fetchProducts, type ProductSummary } from '@/features/commerce/commerce.api';
import { getProductPricing } from '@/features/commerce/product-pricing';
import { fetchServiceListings, type ServiceListing } from '@/features/services/services.api';
import { fetchOpenRequests, type MarketplaceRequest } from '@/features/requests/requests.api';
import { useAuthUser } from '@/features/auth/AuthContext';

import { HorizontalMarketCard } from '@/components/MarketCards';
import { formatMoney } from '@/lib/formatters';
import { HOME_PUBLIC_LIST_TTL_MS } from '@/lib/cache-ttl';

type SectionData = { products: ProductSummary[]; services: ServiceListing[]; requests: MarketplaceRequest[] };

function publicProductSnapshot(item: ProductSummary): ProductSummary {
  return {
    id: item.id,
    name: item.name,
    price: item.price,
    discountPrice: item.discountPrice,
    effectivePrice: item.effectivePrice,
    images: item.images?.slice(0, 2),
    category: item.category ? { name: item.category.name, nameAr: item.category.nameAr } : null,
    store: item.store ? { name: item.store.name, city: item.store.city } : null,
  };
}
function publicServiceSnapshot(item: ServiceListing): ServiceListing {
  return {
    id: item.id,
    title: item.title,
    price: item.price,
    pricingType: item.pricingType,
    images: item.images?.slice(0, 2),
    category: item.category ? { name: item.category.name, nameAr: item.category.nameAr } : null,
    provider: item.provider
      ? {
          businessName: item.provider.businessName,
          sellerProfile: item.provider.sellerProfile
            ? { displayName: item.provider.sellerProfile.displayName }
            : undefined,
        }
      : undefined,
  };
}
function publicRequestSnapshot(item: MarketplaceRequest): MarketplaceRequest {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    description: item.description,
    city: item.city,
    status: item.status,
    budgetMin: item.budgetMin,
    budgetMax: item.budgetMax,
    categoryId: item.categoryId,
    _count: item._count ? { offers: item._count.offers } : undefined,
  };
}

// معالجات ثابتة الهوية (على مستوى الوحدة) كي لا ينكسر React.memo في HorizontalMarketCard.
const openProduct = (id: string) => pushOnce({ pathname: '/products/[id]', params: { id } });
const openService = (id: string) => pushOnce({ pathname: '/services/[id]', params: { id } });
const openRequest = (id: string) => pushOnce({ pathname: '/requests/[id]', params: { id } });

type SectionKey = keyof SectionData;
const CACHE_KEYS: Record<SectionKey, string> = {
  products: 'home:public-products:v1',
  services: 'home:public-services:v1',
  requests: 'home:public-market-requests:v1',
};
const EMPTY: SectionData = { products: [], services: [], requests: [] };

function money(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? formatMoney(amount) : String(value);
}
function firstImage(images?: string[] | null): string | null {
  return images?.find((value) => typeof value === 'string' && /^https?:\/\//i.test(value)) ?? null;
}

function MarketplaceSectionHeader({
  title,
  subtitle,
  onAll,
}: {
  title: string;
  subtitle: string;
  onAll: () => void;
}) {
  return <SectionHeader title={title} subtitle={subtitle} actionLabel="عرض الكل" onAction={onAll} />;
}

function EmptySection({ label, offline, failed = false, onRetry }: { label: string; offline: boolean; failed?: boolean; onRetry?: () => void }) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  if (failed && !offline && onRetry) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>{`تعذر تحميل ${label}.`}</Text>
        <SecondaryButton label="إعادة المحاولة" onPress={onRetry} />
      </View>
    );
  }

  return (
    <View style={styles.emptyBox}>
      <Text style={styles.emptyText}>
        {failed && !offline
          ? `تعذر تحميل ${label} حاليًا.`
          : offline
          ? `لا توجد نسخة محفوظة من ${label} على هذا الجهاز بعد. افتح القسم أثناء الاتصال ليبقى متاحًا لاحقًا.`
          : `لا توجد عناصر ${label} للعرض حاليًا.`}
      </Text>
      {failed && !offline && onRetry ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`إعادة تحميل ${label}`} onPress={onRetry}>
          <Text style={styles.emptyText}>إعادة المحاولة</Text>
        </Pressable>
      ) : undefined}
    </View>
  );
}

export default function HomeMarketplaceSections({ refreshKey = 0 }: { refreshKey?: number }) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const [data, setData] = useState<SectionData>(EMPTY);
  const [, setLoaded] = useState<Record<SectionKey, boolean>>({
    products: false,
    services: false,
    requests: false,
  });
  const [failed, setFailed] = useState<Record<SectionKey, boolean>>({ products: false, services: false, requests: false });
  const [offline, setOffline] = useState(false);
  const savedAt = useRef<Partial<Record<SectionKey, number>>>({});
  const activeRef = useRef(true);
  const loadingRef = useRef(false);
  const forceRefreshQueuedRef = useRef(false);

  const refreshStale = useCallback(async (force = false) => {
    if (loadingRef.current) {
      if (force) forceRefreshQueuedRef.current = true;
      return;
    }
    loadingRef.current = true;
    try {
      let state: Awaited<ReturnType<typeof NetInfo.fetch>> | null = null;
      try {
        state = await NetInfo.fetch();
      } catch {
        /* Unknown connectivity */
      }
      if (!activeRef.current) return;
      if (state?.isConnected === false) {
        setOffline(true);
        return;
      }
      setOffline(false);
      const now = Date.now();
      // Fetch these independent, secondary sections sequentially. This avoids
      // a burst of requests on weak mobile connections while cached content is
      // already visible. A manual pull-to-refresh can bypass the section TTL.
      if (force || !savedAt.current.products || now - savedAt.current.products >= HOME_PUBLIC_LIST_TTL_MS) {
        try {
          const result = await fetchProducts({ page: 1, limit: 8, sortBy: 'createdAt', sortOrder: 'desc' });
          if (!activeRef.current) return;
          const items = result.items.slice(0, 4).map(publicProductSnapshot);
          await writePublicCache(CACHE_KEYS.products, items).catch(() => undefined);
          if (activeRef.current) {
            savedAt.current.products = Date.now();
            setData((current) => ({ ...current, products: items }));
            setLoaded((current) => ({ ...current, products: true }));
            setFailed((current) => ({ ...current, products: false }));
          }
        } catch {
          if (activeRef.current) {
            setLoaded((current) => ({ ...current, products: true }));
            setFailed((current) => ({ ...current, products: true }));
          }
        }
      }
      if (!activeRef.current) return;
      if (force || !savedAt.current.services || now - savedAt.current.services >= HOME_PUBLIC_LIST_TTL_MS) {
        try {
          const items = await fetchServiceListings({ page: 1, limit: 8 });
          if (!activeRef.current) return;
          const limited = items.slice(0, 4).map(publicServiceSnapshot);
          await writePublicCache(CACHE_KEYS.services, limited).catch(() => undefined);
          if (activeRef.current) {
            savedAt.current.services = Date.now();
            setData((current) => ({ ...current, services: limited }));
            setLoaded((current) => ({ ...current, services: true }));
            setFailed((current) => ({ ...current, services: false }));
          }
        } catch {
          if (activeRef.current) {
            setLoaded((current) => ({ ...current, services: true }));
            setFailed((current) => ({ ...current, services: true }));
          }
        }
      }
      if (!activeRef.current) return;
      if (force || !savedAt.current.requests || now - savedAt.current.requests >= HOME_PUBLIC_LIST_TTL_MS) {
        try {
          const result = await fetchOpenRequests({ page: 1, limit: 8, sort: 'newest' });
          if (!activeRef.current) return;
          const items = result.items.slice(0, 4).map(publicRequestSnapshot);
          await writePublicCache(CACHE_KEYS.requests, items).catch(() => undefined);
          if (activeRef.current) {
            savedAt.current.requests = Date.now();
            setData((current) => ({ ...current, requests: items }));
            setLoaded((current) => ({ ...current, requests: true }));
            setFailed((current) => ({ ...current, requests: false }));
          }
        } catch {
          if (activeRef.current) {
            setLoaded((current) => ({ ...current, requests: true }));
            setFailed((current) => ({ ...current, requests: true }));
          }
        }
      }
    } finally {
      loadingRef.current = false;
      if (forceRefreshQueuedRef.current && activeRef.current) {
        forceRefreshQueuedRef.current = false;
        void refreshStale(true);
      }
    }
  }, []);

  useOnlineResync(() => {
    void refreshStale();
  }, { deferWhileScrolling: true });

  useEffect(() => {
    activeRef.current = true;
    void (async () => {
      const keys: SectionKey[] = ['products', 'services', 'requests'];
      await Promise.all(
        keys.map(async (key) => {
          const cached = await readPublicCacheEntry<SectionData[typeof key]>(CACHE_KEYS[key]);
          if (!activeRef.current) return;
          if (cached && Array.isArray(cached.value)) {
            savedAt.current[key] = cached.savedAt;
            setData((current) => ({ ...current, [key]: cached.value.slice(0, 4) }));
            setLoaded((current) => ({ ...current, [key]: true }));
          }
        }),
      );
      await refreshStale();
    })();
    return () => {
      activeRef.current = false;
    };
  }, [refreshStale]);

  useEffect(() => {
    if (refreshKey > 0) void refreshStale(true);
  }, [refreshKey, refreshStale]);


  const hasProducts = data.products.length > 0;
  const hasServices = data.services.length > 0;
  const hasRequests = data.requests.length > 0;

  return (
    <View style={styles.root}>
      <View style={styles.section}>
        <MarketplaceSectionHeader
          title="منتجات مميزة"
          subtitle="منتجات من متاجر السوق المحلية"
          onAll={() => pushOnce('/products')}
        />
        {hasProducts ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
            {data.products.map((item) => (
              <HorizontalMarketCard
                key={item.id}
                title={item.name}
                subtitle={[item.store?.name, item.store?.city].filter(Boolean).join(' · ') || 'متجر محلي'}
                imageUri={firstImage(item.images)}
                price={money(getProductPricing(item).currentPrice)}
                glyph="◇"
                id={item.id}
                onPressItem={openProduct}
              />
            ))}
          </ScrollView>
        ) : (
          <EmptySection label="المنتجات" offline={offline} failed={failed.products} onRetry={() => void refreshStale(true)} />
        )}
      </View>

      <View style={styles.section}>
        <MarketplaceSectionHeader
          title="خدمات قريبة"
          subtitle="مقدمو خدمات في منطقتك"
          onAll={() => pushOnce('/services')}
        />
        {hasServices ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
            {data.services.map((item) => (
              <HorizontalMarketCard
                key={item.id}
                title={item.title}
                subtitle={
                  item.provider?.businessName ||
                  item.provider?.sellerProfile?.displayName ||
                  'مقدم خدمة'
                }
                imageUri={firstImage(item.images)}
                price={money(item.price)}
                glyph="✦"
                id={item.id}
                onPressItem={openService}
              />
            ))}
          </ScrollView>
        ) : (
          <EmptySection label="الخدمات" offline={offline} failed={failed.services} onRetry={() => void refreshStale(true)} />
        )}
      </View>

      <View style={styles.section}>
        <MarketplaceSectionHeader
          title="طلبات السوق"
          subtitle="طلبات مفتوحة من المشترين"
          onAll={() => pushOnce('/requests')}
        />
        {hasRequests ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
            {data.requests.map((item) => (
              <HorizontalMarketCard
                key={item.id}
                title={item.title}
                subtitle={[
                  item.city,
                  item.type === 'SERVICE'
                    ? 'طلب خدمة'
                    : item.type === 'PRODUCT'
                      ? 'طلب منتج'
                      : 'طلب استئجار',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                price={
                  item.budgetMax
                    ? `حتى ${money(item.budgetMax)}`
                    : item.budgetMin
                      ? `من ${money(item.budgetMin)}`
                      : null
                }
                glyph="▤"
                id={item.id}
                onPressItem={openRequest}
              />
            ))}
          </ScrollView>
        ) : (
          <EmptySection label="طلبات السوق" offline={offline} failed={failed.requests} onRetry={() => void refreshStale(true)} />
        )}
      </View>

      {user ? (
        <View style={[styles.ctaCard, styles.ctaCompact]}>
          <Text style={styles.ctaTitle}>تابع طلباتك ومشترياتك</Text>
          <Text style={styles.ctaBody}>
            وصل سريع للطلبات التي أنشأتها، وطلبات الشراء ومتابعة حالتها دون استعلامات إضافية من الرئيسية.
          </Text>
          <View style={styles.ctaRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => pushOnce('/orders')}
              style={({ pressed }) => [styles.ctaPrimary, pressed && styles.pressed]}
            >
              <Text style={styles.ctaPrimaryText}>طلباتي ومشترياتي</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => pushOnce('/my-requests')}
              style={({ pressed }) => [styles.ctaSecondary, pressed && styles.pressed]}
            >
              <Text style={styles.ctaSecondaryText}>طلبات السوق التي أنشأتها</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={() => pushOnce('/login')}
          style={({ pressed }) => [styles.ctaCard, pressed && styles.pressed]}
        >
          <Text style={styles.ctaTitle}>ابدأ بإدارة طلباتك</Text>
          <Text style={styles.ctaLink}>سجّل الدخول لمتابعة مشترياتك وطلباتك ←</Text>
        </Pressable>
      )}
    </View>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  root: {
    gap: spacing.xxl,
  },
  section: {
    gap: spacing.md,
  },
  hScroll: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.xxs, paddingEnd: spacing.sm },
  emptyBox: {
    minHeight: 72,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    backgroundColor: colors.surface,
    padding: spacing.lg,
    justifyContent: 'center',
  },
  emptyText: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    lineHeight: 19,
  },
  pressed: { opacity: ux.pressedOpacity },
  ctaCard: {
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: spacing.xs,
    ...elevation.sm,
  },
  ctaCompact: {
    marginTop: spacing.xs,
  },
  ctaTitle: {
    ...typography.subtitle,
    color: colors.ink,
    textAlign: 'right',
  },
  ctaBody: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    lineHeight: 19,
  },
  ctaLink: {
    ...typography.captionStrong,
    color: colors.brand,
    textAlign: 'right',
  },
  ctaRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  ctaPrimary: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  ctaPrimaryText: {
    ...typography.captionStrong,
    color: colors.onBrand,
  },
  ctaSecondary: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  ctaSecondaryText: {
    ...typography.captionStrong,
    color: colors.brand,
  },
});
