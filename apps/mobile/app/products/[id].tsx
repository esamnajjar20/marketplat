import type { ColorPalette } from '@/theme/tokens';
import { sanitizeGalleryImages } from '@/lib/list-image';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatDate, formatMoney } from '@/lib/formatters';
import { getProductPricing } from '@/features/commerce/product-pricing';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState , useMemo} from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { fetchProduct, fetchProducts, type ProductSummary } from '@/features/commerce/commerce.api';
import { ApiError } from '@/api/client';
import { startConversationWithUser } from '@/features/messaging/messaging.api';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMixedRecommendations, type RecommendationItem } from '@/features/discovery/discovery.api';
import { Badge, DetailScaffold, PrimaryButton, SecondaryButton, SectionCard } from '@/components/ui';
import { FavoriteButton } from '@/components/ui/FavoriteButton';
import { MediaGallery } from '@/components/ui/MediaGallery';
import { ProductAttributeList } from '@/components/ui/ProductAttributeList';
import { RatingStars } from '@/components/ui/RatingStars';
import { SaveOfflineButton } from '@/components/ui/SaveOfflineButton';
import { ShareButton } from '@/components/ui/ShareButton';
import { ProductCard } from '@/components/ui/ProductCard';
import { fontSizes, elevation, radius, spacing, typography, fontWeights } from '@/theme/tokens';
import { showToast } from '@/lib/toast';
import { COPY } from '@/lib/copy';
import { viewsCountLabel } from '@/lib/result-count';

function money(value: unknown): string {
  const n = Number(value);
  return value !== null && value !== undefined && value !== '' && Number.isFinite(n)
    ? formatMoney(n)
    : 'السعر عند التواصل';
}
function availabilityLabel(value?: string): string {
  if (value === 'OUT_OF_STOCK') return 'غير متوفر';
  if (value === 'LIMITED') return 'كمية محدودة';
  return 'متوفر';
}
function dateLabel(value?: string): string | null {
  if (!value) return null;
  const formatted = formatDate(value, 'date');
  return formatted === 'غير متاح' ? null : formatted;
}
function displayPayments(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>;
      const label = row.labelAr ?? row.label ?? row.nameAr ?? row.name ?? row.method;
      return typeof label === 'string' ? label : '';
    }
    return '';
  }).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,،؛|]/).map((part) => part.trim()).filter(Boolean);
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).filter(([, enabled]) => enabled === true).map(([key]) => key);
  }
  return [];
}

function Fact({ icon, text, colors, tone = 'muted' }: { icon: GlyphName; text: string; colors: ColorPalette; tone?: 'muted' | 'danger' | 'accent' }) {
  const iconColor = tone === 'danger' ? colors.danger : tone === 'accent' ? colors.accent : colors.muted;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surfaceSecondary, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: 7 }}>
      <AppIcon name={icon} size={14} color={iconColor} />
      <Text style={{ color: colors.inkSecondary, fontSize: fontSizes[12], fontWeight: fontWeights.medium }}>{text}</Text>
    </View>
  );
}

export default function ProductDetailScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [contacting, setContacting] = useState(false);
  const contactingRef = useRef(false);
  const loadSeq = useRef(0);
  const [item, setItem] = useState<ProductSummary | null>(null);
  const [sameStoreProducts, setSameStoreProducts] = useState<ProductSummary[]>([]);
  const [recommendations, setRecommendations] = useState<RecommendationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorPermanent, setErrorPermanent] = useState(false);

  const load = useCallback(async () => {
    if (!id) { setLoading(false); setError('معرّف المنتج غير صالح.'); return; }
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    setErrorPermanent(false);
    setItem(null);
    setSameStoreProducts([]);
    setRecommendations([]);
    try {
      const product = await fetchProduct(id);
      if (seq === loadSeq.current) setItem(product);
    }
    catch (e) {
      if (seq !== loadSeq.current) return;
      if (e instanceof ApiError && (e.code === 'PUBLIC_ACCOUNT_BLOCKED' || e.status === 404 || e.status === 403 || e.status === 410)) setErrorPermanent(true);
      if (e instanceof ApiError && e.code === 'PUBLIC_ACCOUNT_BLOCKED') {
        setItem(null);
        setError('هذا الحساب محظور، ولا يمكن عرض المنتج أو محتواه.');
      } else setError(e instanceof Error ? e.message : 'تعذر تحميل المنتج.');
    }
    finally { if (seq === loadSeq.current) setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); return () => { loadSeq.current += 1; }; }, [load]);

  useEffect(() => {
    let active = true;
    if (!item?.id) return () => { active = false; };
    // These calls happen once per product detail, never once per recommendation card.
    void Promise.allSettled([
      item.store?.id ? fetchProducts({ storeId: item.store.id, page: 1, limit: 7 }) : Promise.resolve({ items: [] as ProductSummary[] }),
      fetchMixedRecommendations(8, accessToken),
    ]).then(([storeResult, recResult]) => {
      if (!active) return;
      if (storeResult.status === 'fulfilled') setSameStoreProducts(storeResult.value.items.filter((product) => product.id !== item.id).slice(0, 6));
      if (recResult.status === 'fulfilled') setRecommendations((recResult.value.products ?? []).filter((product) => product.id !== item.id).slice(0, 6));
    });
    return () => { active = false; };
  }, [accessToken, item?.id, item?.store?.id]);

  const sellerUserId = item?.store?.sellerProfile?.userId;
  const isOwner = !!user?.id && sellerUserId === user.id;
  // أثناء استعادة الجلسة لا نعرض أزرار الضيف للمالك.
  const sessionPending = isRestoring && !user;
  const canOrder = !!item?.store?.id && !isOwner && item.availability !== 'OUT_OF_STOCK' && item.status !== 'PAUSED' && item.status !== 'DELETED';
  // Keep the contact route discoverable to guests; they can sign in and return here.
  const canMessage = !!sellerUserId && !isOwner;
  const paymentMethods = displayPayments(item?.store?.sellerProfile?.paymentMethods);

  const onOrder = useCallback(() => {
    if (!item || isRestoring) return;
    if (user) pushOnce({ pathname: '/order-checkout', params: { productId: item.id } });
    else pushOnce({ pathname: '/login', params: { redirect: `/products/${encodeURIComponent(item.id)}` } });
  }, [isRestoring, item, user]);

  const onMessageStore = useCallback(() => {
    if (!item || !sellerUserId || contactingRef.current || isRestoring) return;
    if (!user || !accessToken) {
      pushOnce({ pathname: '/login', params: { redirect: `/products/${encodeURIComponent(item.id)}` } });
      return;
    }
    contactingRef.current = true;
    setContacting(true);
    void startConversationWithUser(sellerUserId, accessToken, { type: 'product', id: item.id }, csrfToken)
      .then((conversation) => pushOnce({ pathname: '/messages/[id]', params: { id: conversation.id } }))
      .catch((err) => showToast('تعذر بدء المحادثة', err instanceof Error ? err.message : COPY.tryAgain, 'error'))
      .finally(() => { contactingRef.current = false; setContacting(false); });
  }, [accessToken, csrfToken, isRestoring, item, sellerUserId, user]);

  const messageLabel = !user && !isRestoring ? 'سجّل الدخول لمراسلة المتجر' : contacting ? 'جارٍ فتح المحادثة…' : 'مراسلة المتجر';
  const pricing = item ? getProductPricing(item) : null;
  const orderPrice = pricing?.currentPrice ?? item?.price;
  const orderPriceNumber = Number(orderPrice);
  const hasOrderPrice = orderPrice !== null && orderPrice !== undefined && orderPrice !== '' && Number.isFinite(orderPriceNumber);
  const orderLabel = hasOrderPrice ? `اطلب الآن · ${formatMoney(orderPriceNumber)}` : 'اطلب الآن';

  const footer = item && !isOwner && !sessionPending ? (
    <View style={styles.bar}>
      {canOrder ? <PrimaryButton style={styles.barButton} textStyle={styles.barButtonText} label={orderLabel} onPress={onOrder} /> : null}
      {canMessage ? (
        canOrder
          ? <SecondaryButton style={styles.barButton} textStyle={styles.barButtonText} label={messageLabel} busy={contacting} onPress={onMessageStore} />
          : <PrimaryButton style={styles.barButton} textStyle={styles.barButtonText} label={messageLabel} busy={contacting} onPress={onMessageStore} />
      ) : null}
    </View>
  ) : null;

  const renderProductCards = (products: ProductSummary[], labelPrefix: string) => products.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recommendationList}>
    {products.map((product) => <ProductCard key={product.id} product={product} layout="grid" onPress={() => pushOnce(`/products/${encodeURIComponent(product.id)}`)} />)}
  </ScrollView> : <Text style={styles.muted}>{labelPrefix === 'store' ? 'لا توجد منتجات أخرى منشورة من هذا المتجر.' : 'ستظهر اقتراحات مناسبة عند توفرها.'}</Text>;


  const recommendationProducts: ProductSummary[] = recommendations.map((product) => ({
    id: product.id, name: product.name || product.title || 'منتج', price: (product.price ?? '') as string | number,
    description: product.description ?? undefined, images: product.images ?? (product.image ? [product.image] : []),
  }));

  const store = item?.store;
  const rawStoreRating = store?.sellerProfile?.averageRating;
  const storeRating = rawStoreRating != null && Number.isFinite(Number(rawStoreRating)) ? Number(rawStoreRating) : null;

  return <DetailScaffold title="تفاصيل المنتج" right={item ? (
    <View style={styles.headerActions}>
      <FavoriteButton iconOnly entityType="products" entityId={item.id} label="المنتج" />
      <ShareButton resource="products" id={item.id} title={item.name} iconOnly />
    </View>
  ) : undefined} loading={loading} loadingMessage="جاري تحميل المنتج…" error={error} errorRetryable={!errorPermanent} onRetry={() => { void load(); }} footer={footer}>
    {item ? <>
      <MediaGallery images={sanitizeGalleryImages(item.images)} title={item.name} showCounter />
      <View style={styles.pad}>
        <View style={styles.hero}>
          <View style={styles.priceRow}>
            <Text style={styles.price}>{money(pricing?.currentPrice ?? item.price)}</Text>
            {pricing?.hasDiscount ? <>
              <Text style={styles.oldPrice}>{money(pricing.originalPrice)}</Text>
              {pricing.discountPercentage != null ? <Badge label={`خصم ${pricing.discountPercentage}%`} tone="success" /> : null}
            </> : null}
          </View>
          <Text style={styles.title}>{item.name}</Text>
          <View style={styles.factRow}>
            {item.category?.nameAr || item.category?.name ? <Fact icon="tag" text={item.category?.nameAr || item.category?.name || ''} colors={colors} /> : null}
            <Fact icon={item.availability === 'OUT_OF_STOCK' || item.availability === 'LIMITED' ? 'warning' : 'check'} text={availabilityLabel(item.availability)} colors={colors} tone={item.availability === 'OUT_OF_STOCK' ? 'danger' : item.availability === 'LIMITED' ? 'accent' : 'muted'} />
            {item.availability === 'LIMITED' && typeof item.stockQuantity === 'number' && item.stockQuantity > 0 ? <Fact icon="warning" text={`بقي ${item.stockQuantity} فقط`} colors={colors} tone="accent" /> : null}
            {typeof item.views === 'number' ? <Fact icon="eye" text={viewsCountLabel(item.views)} colors={colors} /> : null}
            {dateLabel(item.createdAt) ? <Fact icon="calendar" text={dateLabel(item.createdAt) || ''} colors={colors} /> : null}
          </View>
          {isOwner ? <PrimaryButton label="تعديل المنتج" variant="secondary" onPress={() => pushOnce({ pathname: '/product-editor', params: { id: item.id } })} /> : null}
          <SaveOfflineButton id={item.id} kind="product" title={item.name} payload={{ id: item.id, title: item.name, description: item.description ?? '', price: pricing?.currentPrice ?? item.price, createdAt: item.createdAt, images: item.images ?? [] }} />
        </View>

        <SectionCard>
          <Text style={styles.sectionTitle}>وصف المنتج</Text>
          <Text style={styles.description}>{item.description?.trim() || 'لا يوجد وصف إضافي لهذا المنتج.'}</Text>
        </SectionCard>

        <ProductAttributeList fields={store?.storeType?.fields} attributes={item.attributes} />

        {store?.name ? <SectionCard>
          <Text style={styles.sectionTitle}>معلومات المتجر</Text>
          <Pressable
            accessibilityRole="button"
            disabled={!store.id}
            onPress={() => { if (store.id) pushOnce(`/stores/${encodeURIComponent(store.id)}`); }}
            style={styles.storeRow}
          >
            {store.logoUrl ? (
              <AppImage uri={store.logoUrl} style={styles.storeLogo} resizeMode="cover" />
            ) : (
              <View style={styles.storeLogo}><AppIcon name="store" size={24} color={colors.brandOnSoft} /></View>
            )}
            <View style={styles.storeInfo}>
              <Text style={styles.storeName}>{store.name}</Text>
              <Text style={styles.meta}>{store.city || 'الموقع غير محدد'}</Text>
              {storeRating !== null ? <View style={styles.ratingLine}><RatingStars score={storeRating} count={store.sellerProfile?.totalRatings} /></View> : null}
            </View>
            <AppIcon name="forward" size={20} color={colors.mutedSoft} />
          </Pressable>
          {store.sellerProfile?.verified ? <Badge label="متجر موثّق" tone="success" /> : null}
          {!isOwner ? <PrimaryButton label="الإبلاغ عن المنتج" variant="ghost" onPress={() => pushOnce({ pathname: '/report/[targetType]/[targetId]', params: { targetType: 'products', targetId: item.id } })} /> : null}
        </SectionCard> : null}

        {paymentMethods.length ? <SectionCard><Text style={styles.sectionTitle}>وسائل الدفع المتاحة</Text><View style={styles.pills}>{paymentMethods.map((method, index) => <View key={`${method}-${index}`} style={styles.paymentPill}><Text style={styles.paymentText}>{method}</Text></View>)}</View><Text style={styles.muted}>تأكد من الاتفاق مع البائع على وسيلة الدفع قبل إتمام الطلب.</Text></SectionCard> : null}

        <SectionCard><Text style={styles.sectionTitle}>نصائح السلامة</Text><Text style={styles.description}>افحص المنتج وتأكد من مطابقة المواصفات قبل الدفع. تجنّب إرسال بياناتك البنكية أو رموز التحقق، ولا تحول المال خارج وسائل الدفع التي تثق بها. احتفظ بالمحادثة وإثبات الدفع عند الحاجة.</Text></SectionCard>

        {sameStoreProducts.length > 0 ? <SectionCard><Text style={styles.sectionTitle}>من المتجر نفسه</Text>{renderProductCards(sameStoreProducts, 'store')}</SectionCard> : null}
        {recommendationProducts.length > 0 ? <SectionCard><Text style={styles.sectionTitle}>قد يعجبك</Text>{renderProductCards(recommendationProducts, 'recommended')}</SectionCard> : null}
      </View>
    </> : null}
  </DetailScaffold>;
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  pad: { paddingHorizontal: spacing.lg, gap: spacing.lg, marginTop: -28 },
  hero: { backgroundColor: colors.surface, borderRadius: radius.hero, padding: spacing.lg, gap: spacing.md, ...elevation.md },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  price: { color: colors.brandDark, fontSize: fontSizes[30], fontWeight: '800', textAlign: 'right', letterSpacing: -0.3 },
  oldPrice: { ...typography.caption, color: colors.muted, textDecorationLine: 'line-through', textAlign: 'right' },
  title: { color: colors.ink, fontSize: fontSizes[20], lineHeight: 28, fontWeight: fontWeights.bold, textAlign: 'right' },
  factRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  description: { ...typography.body, color: colors.ink, lineHeight: 24, textAlign: 'right' },
  sectionTitle: { ...typography.subtitle, color: colors.ink, textAlign: 'right' },
  muted: { ...typography.caption, color: colors.muted, textAlign: 'right' },
  meta: { ...typography.caption, color: colors.muted, textAlign: 'right' },
  storeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  storeLogo: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  storeInfo: { flex: 1, gap: spacing.xxs },
  storeName: { color: colors.ink, ...typography.bodyStrong, textAlign: 'right' },
  ratingLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  paymentPill: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.pill, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.border },
  paymentText: { ...typography.captionStrong, color: colors.brandOnSoft },
  recommendationList: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.xs },
  bar: {
    flexDirection: 'row', gap: spacing.sm,
    marginHorizontal: -spacing.lg, marginVertical: -spacing.md,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    backgroundColor: colors.mediaControlOverlay,
  },
  barButton: { flex: 1, minHeight: 52, borderRadius: radius.xl },
  barButtonText: { fontSize: fontSizes[16], fontWeight: fontWeights.semibold },
});
