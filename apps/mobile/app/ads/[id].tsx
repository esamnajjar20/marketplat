import { secureRandomToken } from '@/lib/operation-id';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatNumber, formatDate as formatSharedDate } from '@/lib/formatters';
import { adPriceLabel } from '@/lib/ad-price';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { enqueueFavoriteState, listPendingFavoriteStates, readFavoriteAdIds, updateFavoriteAdId } from '@/features/ads/favorites.store';
import { setFavoriteAdState } from '@/features/ads/favorites.api';
import { ApiError } from '@/api/client';
import { fetchAdDetail, fetchPublicAds, getCachedAdDetail, type AdDetail, type AdListItem } from '@/features/ads/ads.api';
import { recordRecentlyViewedAd } from '@/features/ads/recently-viewed';
import { AppImage } from '@/components/AppImage';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { startConversationFromAd } from '@/features/messaging/messaging.api';
import { ShareButton } from '@/components/ui/ShareButton';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { AdPhotoGallery } from '@/components/ad-detail/AdPhotoGallery';
import { AdDetailLayout } from '@/components/ad-detail/AdDetailLayout';
import { AdSellerCard } from '@/components/ad-detail/AdSellerCard';
import { getAdFooterAction } from '@/components/ad-detail/presentation';
import { CategoryIcon, categoryTone } from '@/components/CategoryIcon';
import { SaveOfflineButton } from '@/components/ui/SaveOfflineButton';
import { Badge, Notice, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import { fontSizes, spacing, typography, fontWeights, radius, ux } from '@/theme/tokens';
import { domainLabel } from '@/lib/status-labels';

function formatPrice(price: AdDetail['price']): string {
  return adPriceLabel(price);
}

function formatDate(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return formatSharedDate(date, 'date');
}

function Fact({ icon, text, colors, slug }: { icon: GlyphName; text: string; colors: ColorPalette; slug?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, maxWidth: '100%', backgroundColor: colors.surfaceSecondary, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
      {slug !== undefined ? <CategoryIcon slug={slug} size={23} /> : <AppIcon name={icon} size={14} color={colors.muted} />}
      <Text style={{ color: colors.inkSecondary, fontSize: fontSizes[12], fontWeight: fontWeights.medium, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

export default function AdDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  return <AdDetailContent key={id ?? ''} id={id} />;
}

function AdDetailContent({ id }: { id?: string }) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const [ad, setAd] = useState<AdDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorPermanent, setErrorPermanent] = useState(false);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [favoriteMessage, setFavoriteMessage] = useState<string | null>(null);
  const [startingConversation, setStartingConversation] = useState(false);
  const [conversationMessage, setConversationMessage] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState(false);
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const current = ++loadSequence.current;
    if (!id) {
      setErrorPermanent(true);
      setErrorMessage('رابط الإعلان غير مكتمل.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMessage(null);
    setErrorPermanent(false);
    setCacheNotice(false);
    let hasCachedAd = false;
    try {
      const cached = await getCachedAdDetail(id);
      if (cached) {
        hasCachedAd = true;
        if (current === loadSequence.current) { setAd(cached); setLoading(false); }
      }
    } catch {
      /* Cache is optional; continue with network. */
    }
    try {
      const fresh = await fetchAdDetail(id);
      if (current === loadSequence.current) setAd(fresh);
    } catch (error) {
      if (current !== loadSequence.current) return;
      const permanent = error instanceof ApiError && (error.code === 'PUBLIC_ACCOUNT_BLOCKED' || error.status === 404 || error.status === 403 || error.status === 410);
      if (error instanceof ApiError && error.code === 'PUBLIC_ACCOUNT_BLOCKED') {
        setErrorPermanent(true);
        setAd(null);
        setCacheNotice(false);
        setErrorMessage('هذا الحساب محظور، ولا يمكن عرض الإعلان أو محتواه.');
      } else {
        if (hasCachedAd) setCacheNotice(true);
        if (!hasCachedAd) {
          setErrorPermanent(permanent);
          setErrorMessage(
            error instanceof ApiError || error instanceof Error
              ? error.message
              : 'تعذر تحميل تفاصيل الإعلان.',
          );
        }
      }
    } finally {
      if (current === loadSequence.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    return () => { loadSequence.current += 1; };
  }, [load]);

  // تسجيل الإعلان في سجل «شوهد مؤخرًا» لقسم «واصل التصفح» في الرئيسية.
  useEffect(() => {
    if (ad) void recordRecentlyViewedAd(ad);
  }, [ad]);

  useEffect(() => {
    let active = true;
    if (!id) return () => { active = false; };
    void (async () => {
      try {
        const localIds = await readFavoriteAdIds(user?.id);
        const pending = user?.id ? await listPendingFavoriteStates(user.id) : [];
        if (!active) return;
        const matchingPending = pending.filter((entry) => entry.adId === id);
        const latestPending = matchingPending[matchingPending.length - 1];
        setIsFavorite(latestPending ? latestPending.favorited : localIds.includes(id));
      } catch {
        /* Local favorite state is best-effort; lifecycle bridge owns sync. */
      }
    })();
    return () => { active = false; };
  }, [id, user?.id]);

  const onToggleFavorite = useCallback(async () => {
    if (!accessToken) {
      setFavoriteMessage('لحفظ المفضلة ومزامنتها، سجّل الدخول أولًا.');
      return;
    }
    if (!id || favoriteBusy) return;
    setFavoriteBusy(true);
    setFavoriteMessage(null);
    const next = !isFavorite;
    try {
      const operationId = `fav-${Date.now()}-${secureRandomToken(8)}`;
      await setFavoriteAdState(id, next, accessToken, operationId, csrfToken);
      setIsFavorite(next);
      await updateFavoriteAdId(id, next, user?.id);
      setFavoriteMessage(next ? 'أُضيف الإعلان إلى المفضلة.' : 'أُزيل الإعلان من المفضلة.');
    } catch (error) {
      if (error instanceof ApiError && error.status === undefined && user?.id) {
        try {
          const operationId = `fav-${Date.now()}-${secureRandomToken(8)}`;
          await enqueueFavoriteState({
            userId: user.id,
            adId: id,
            favorited: next,
            previousFavorited: isFavorite,
            operationId,
          });
          setIsFavorite(next);
          await updateFavoriteAdId(id, next, user?.id);
          setFavoriteMessage('حُفظ التغيير على هذا الجهاز، وسيُزامَن عند عودة الاتصال.');
        } catch (queueError) {
          setFavoriteMessage(
            queueError instanceof Error ? queueError.message : 'تعذر حفظ التغيير محليًا.',
          );
        }
      } else {
        setFavoriteMessage(
          error instanceof Error ? error.message : 'تعذر تحديث المفضلة. لم يتم تأكيد التغيير.',
        );
      }
    } finally {
      setFavoriteBusy(false);
    }
  }, [accessToken, csrfToken, favoriteBusy, id, isFavorite, user?.id]);

  const images = useMemo(() => (ad?.images ?? []).filter(
    (url) => typeof url === 'string' && /^(https?:|file:|content:)/i.test(url),
  ), [ad?.images]);

  const onMessageSeller = useCallback(async () => {
    if (!accessToken) {
      pushOnce('/login');
      return;
    }
    if (!id || startingConversation || (user?.id && ad?.user?.id === user.id)) return;
    setStartingConversation(true);
    setConversationMessage(null);
    try {
      const conversation = await startConversationFromAd(id, accessToken, csrfToken);
      pushOnce({ pathname: '/messages/[id]', params: { id: conversation.id } });
    } catch (error) {
      setConversationMessage(
        error instanceof Error ? error.message : 'تعذر بدء المحادثة. حاول مرة أخرى.',
      );
    } finally {
      setStartingConversation(false);
    }
  }, [accessToken, ad?.user?.id, csrfToken, id, startingConversation, user?.id]);

  const isOwner = !!user?.id && ad?.user?.id === user.id;
  const sellerId = ad?.user?.id;
  const footerAction = ad ? getAdFooterAction(isOwner, Boolean(sellerId)) : null;
  const footer = footerAction === 'edit' && ad ? (
    <PrimaryButton label="تعديل الإعلان" variant="secondary" onPress={() => pushOnce({ pathname: '/ad-editor', params: { id: ad.id } })} />
  ) : footerAction === 'message' ? (
    <>
      {conversationMessage ? <Notice>{conversationMessage}</Notice> : null}
      <PrimaryButton label={startingConversation ? 'جارٍ فتح المحادثة…' : 'مراسلة البائع'} onPress={() => void onMessageSeller()} busy={startingConversation} />
    </>
  ) : null;
  const categoryName = ad?.category?.nameAr?.trim() || ad?.category?.name?.trim();
  // The detail API has no category slug. Match known English category names only;
  // categoryTone/CategoryIcon fall back to the shared neutral pastel otherwise.
  const categorySlug = ad?.category?.name?.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ?? '';
  const date = formatDate(ad?.createdAt);

  return (
    <AdDetailLayout
      right={ad ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isFavorite ? 'إزالة الإعلان من المفضلة' : 'إضافة الإعلان إلى المفضلة'}
            accessibilityState={{ selected: isFavorite, disabled: favoriteBusy }}
            disabled={favoriteBusy}
            onPress={() => { if (!accessToken) pushOnce('/login'); else void onToggleFavorite(); }}
            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.brandSoft }}
          >
            <AppIcon name={isFavorite ? 'favoriteActive' : 'favorite'} size={22} color={colors.brandOnSoft} />
          </Pressable>
          <ShareButton resource="ads" id={ad.id} title={ad.title} iconOnly />
        </View>
      ) : undefined}
      loading={loading}
      error={errorMessage}
      onRetry={errorPermanent ? undefined : () => void load()}
      footer={footer}
    >
      {ad ? (
        <>
          <AdPhotoGallery key={ad.id} images={images} title={ad.title} tone={categoryTone(categorySlug)} />

          <View style={styles.pad}>
            <View style={styles.hero}>
              <Text style={styles.price}>{formatPrice(ad.price)}</Text>
              <Text accessibilityRole="header" style={styles.title}>{ad.title}</Text>
              <View style={styles.factRow}>
                {ad.city ? <Fact icon="pin" text={ad.city} colors={colors} /> : null}
                {categoryName ? <Fact icon="tag" slug={categorySlug} text={categoryName} colors={colors} /> : null}
                {ad.condition ? <Fact icon="check" text={domainLabel('adCondition', ad.condition, 'الحالة غير محددة')} colors={colors} /> : null}
                {date ? <Fact icon="calendar" text={date} colors={colors} /> : null}
                {typeof ad.views === 'number' ? <Fact icon="eye" text={`${formatNumber(ad.views)} مشاهدة`} colors={colors} /> : null}
              </View>
              {ad.isNegotiable || ad.status ? <View style={styles.badgeRow}>
                {ad.isNegotiable ? <Badge label="السعر قابل للتفاوض" tone="brand" /> : null}
                {ad.status ? <Badge label={domainLabel('ad', ad.status, 'حالة الإعلان غير معروفة')} tone={ad.status === 'ACTIVE' ? 'success' : 'muted'} /> : null}
              </View> : null}
              {favoriteMessage ? <Notice tone="muted">{favoriteMessage}</Notice> : null}
              {cacheNotice ? <Notice tone="muted">تعرض هذه البيانات نسخة محفوظة؛ تعذر التحقق من أحدث تحديث.</Notice> : null}
              <SaveOfflineButton id={ad.id} kind="ad" title={ad.title} payload={{ id: ad.id, title: ad.title, description: ad.description, price: ad.price, city: ad.city, condition: ad.condition, createdAt: ad.createdAt, images }} />
            </View>

            <SectionCard>
              <SectionHeader title="وصف الإعلان" />
              <Text style={styles.description}>
                {ad.description?.trim() || 'لم يضف صاحب الإعلان وصفًا إضافيًا.'}
              </Text>
            </SectionCard>

            <AdSellerCard ad={ad} isOwner={isOwner} onProfile={sellerId ? () => pushOnce({ pathname: '/profile/[id]', params: { id: sellerId } }) : undefined} />

            <SectionCard>
              <SectionHeader title="نصائح السلامة" />
              <Text style={styles.description}>التقِ بالبائع في مكان عام وآمن، وافحص السلعة قبل الدفع. لا تشارك كلمات المرور أو رموز التحقق، وتجنب التحويل المسبق إلى جهة لا تثق بها. احتفظ بالمحادثة وإثبات الدفع.</Text>
              {!isOwner ? (
                <PrimaryButton label="الإبلاغ عن الإعلان" variant="ghost" onPress={() => pushOnce({
                  pathname: '/report/[targetType]/[targetId]', params: { targetType: 'ads', targetId: ad.id },
                })} />
              ) : null}
            </SectionCard>

            <SimilarAdsSection ad={ad} styles={styles} />
          </View>
        </>
      ) : null}
    </AdDetailLayout>
  );
}

type DetailStyles = ReturnType<typeof createThemeStyles>;

/** «إعلانات مشابهة»: نفس التصنيف، يستثني الإعلان الحالي (نمط OLX/dubizzle أسفل صفحة الإعلان).
 *  يختفي القسم عند التعذّر أو غياب نتائج. */
function SimilarAdsSection({ ad, styles }: { ad: AdDetail; styles: DetailStyles }) {
  const { colors } = useAppTheme();
  const categoryId = ad.category?.id ?? '';
  const { data } = useAsyncResource(
    async () => (categoryId ? fetchPublicAds({ categoryId, limit: 8 }) : { items: [] as AdListItem[] }),
    { key: `similar-ads:${ad.id}:${categoryId}`, tag: 'similar-ads', mapError: () => 'تعذر تحميل إعلانات مشابهة.' },
  );
  const items = (data?.items ?? []).filter((item) => item.id !== ad.id).slice(0, 6);
  if (items.length === 0) return null;
  return (
    <SectionCard>
      <SectionHeader title="إعلانات مشابهة" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.similarRow}>
        {items.map((item) => {
          const imageUri = isAllowedMediaUrl(item.images?.[0]) ? item.images[0] : null;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={item.title}
              onPress={() => pushOnce(`/ads/${encodeURIComponent(item.id)}`)}
              style={({ pressed }) => [styles.similarCard, pressed && styles.pressed]}
            >
              {imageUri ? (
                <AppImage
                  uri={imageUri}
                  variant="list"
                  style={styles.similarImage}
                  accessibilityLabel={item.title}
                  fallback={<View style={[styles.similarImage, styles.similarImageFallback]}><AppIcon name="image" size={22} color={colors.brandOnSoft} /></View>}
                />
              ) : (
                <View style={[styles.similarImage, styles.similarImageFallback]}>
                  <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                </View>
              )}
              <Text numberOfLines={2} style={styles.similarTitle}>{item.title}</Text>
              <Text numberOfLines={1} style={styles.similarPrice}>{formatAdListPrice(item.price)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </SectionCard>
  );
}

function formatAdListPrice(price: AdListItem['price']): string {
  return adPriceLabel(price);
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  pad: { gap: spacing.lg },
  hero: { backgroundColor: colors.surface, borderRadius: radius.hero, padding: spacing.lg, gap: spacing.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  factRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  pressed: { opacity: ux.pressedOpacity },
  similarRow: { gap: spacing.md, paddingHorizontal: 2, paddingVertical: spacing.xs },
  similarCard: { width: 132, gap: spacing.xs },
  similarImage: { width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.surface },
  similarImageFallback: { backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  similarTitle: { color: colors.ink, ...typography.caption },
  similarPrice: { color: colors.brand, ...typography.caption, fontWeight: fontWeights.bold },
  price: { color: colors.brandDark, ...typography.display, textAlign: 'right' },
  title: {
    color: colors.ink,
    ...typography.title,
    textAlign: 'right',
  },
  description: {
    color: colors.ink,
    ...typography.body,
    textAlign: 'right',
  },
});
