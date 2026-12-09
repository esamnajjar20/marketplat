import { secureRandomToken } from '@/lib/operation-id';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney, formatNumber, formatDate as formatSharedDate } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { StyleSheet, View } from 'react-native';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { enqueueFavoriteState, listPendingFavoriteStates, readFavoriteAdIds, updateFavoriteAdId } from '@/features/ads/favorites.store';
import { setFavoriteAdState } from '@/features/ads/favorites.api';
import { ApiError } from '@/api/client';
import { fetchAdDetail, fetchPublicAds, getCachedAdDetail, type AdDetail, type AdListItem } from '@/features/ads/ads.api';
import { recordRecentlyViewedAd } from '@/features/ads/recently-viewed';
import { Avatar } from '@/components/ui/Avatar';
import { AppImage } from '@/components/AppImage';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { ScrollView } from 'react-native';
import { startConversationFromAd } from '@/features/messaging/messaging.api';
import { ShareButton } from '@/components/ui/ShareButton';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { MediaGallery } from '@/components/ui/MediaGallery';
import { SaveOfflineButton } from '@/components/ui/SaveOfflineButton';
import { Badge, DetailScaffold, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { fontSizes, spacing, typography, fontWeights, radius, elevation, ux } from '@/theme/tokens';
import { domainLabel } from '@/lib/status-labels';

function formatPrice(price: AdDetail['price']): string {
  if (price === null || price === undefined || price === '') return 'السعر عند التواصل';
  const amount = Number(price);
  return Number.isFinite(amount)
    ? formatMoney(amount)
    : String(price);
}

function formatDate(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return formatSharedDate(date, 'date');
}

function Fact({ icon, text, colors }: { icon: GlyphName; text: string; colors: ColorPalette }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surfaceSecondary, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: 7 }}>
      <AppIcon name={icon} size={14} color={colors.muted} />
      <Text style={{ color: colors.inkSecondary, fontSize: fontSizes[12], fontWeight: fontWeights.medium }}>{text}</Text>
    </View>
  );
}

export default function AdDetailScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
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
      setErrorMessage('رابط الإعلان غير مكتمل.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMessage(null);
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

  const images = (ad?.images ?? []).filter(
    (url) => typeof url === 'string' && /^(https?:|file:|content:)/i.test(url),
  );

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

  const footer =
    ad && !isOwner ? (
      <PrimaryButton
        label={startingConversation ? 'جارٍ فتح المحادثة…' : 'مراسلة البائع'}
        onPress={() => {
          void onMessageSeller();
        }}
        busy={startingConversation}
      />
    ) : null;

  return (
    <DetailScaffold
      title="تفاصيل الإعلان"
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
      loadingMessage="جاري تحميل تفاصيل الإعلان…"
      error={errorMessage}
      errorRetryable={!errorPermanent}
      onRetry={() => {
        void load();
      }}
      footer={footer}
    >
      {ad ? (
        <>
          <MediaGallery images={images} title={ad.title} />

          <View style={styles.pad}>
            <View style={styles.hero}>
              <Text style={styles.price}>{formatPrice(ad.price)}</Text>
              <Text style={styles.title}>{ad.title}</Text>
              <View style={styles.factRow}>
                {ad.city ? <Fact icon="pin" text={ad.city} colors={colors} /> : null}
                {ad.category?.nameAr || ad.category?.name ? <Fact icon="tag" text={ad.category?.nameAr || ad.category?.name || ''} colors={colors} /> : null}
                {ad.condition ? <Fact icon="check" text={domainLabel('adCondition', ad.condition, ad.condition || '')} colors={colors} /> : null}
                {formatDate(ad.createdAt) ? <Fact icon="calendar" text={formatDate(ad.createdAt) || ''} colors={colors} /> : null}
                {typeof ad.views === 'number' ? <Fact icon="eye" text={`${formatNumber(ad.views)} مشاهدة`} colors={colors} /> : null}
              </View>
              <View style={styles.badgeRow}>
                {ad.isNegotiable ? <Badge label="السعر قابل للتفاوض" tone="brand" /> : null}
                {ad.status ? <Badge label={domainLabel('ad', ad.status, ad.status)} tone={ad.status === 'ACTIVE' ? 'success' : 'muted'} /> : null}
              </View>
              {favoriteMessage ? <Notice tone="muted">{favoriteMessage}</Notice> : null}
              {cacheNotice ? <Notice tone="muted">تعرض هذه البيانات نسخة محفوظة؛ تعذر التحقق من أحدث تحديث.</Notice> : null}
              {isOwner ? <PrimaryButton label="تعديل الإعلان" variant="secondary" onPress={() => pushOnce({ pathname: '/ad-editor', params: { id: ad.id } })} /> : null}
              <SaveOfflineButton id={ad.id} kind="ad" title={ad.title} payload={{ id: ad.id, title: ad.title, description: ad.description, price: ad.price, city: ad.city, condition: ad.condition, createdAt: ad.createdAt, images }} />
              {conversationMessage ? <Notice tone="error">{conversationMessage}</Notice> : null}
            </View>

            <SectionCard>
              <Text style={styles.sectionTitle}>وصف الإعلان</Text>
              <Text style={styles.description}>
                {ad.description?.trim() || 'لم يضف صاحب الإعلان وصفًا إضافيًا.'}
              </Text>
            </SectionCard>

            <SectionCard>
              <Text style={styles.sectionTitle}>نصائح السلامة</Text>
              <Text style={styles.description}>التقِ بالبائع في مكان عام وآمن، وافحص السلعة قبل الدفع. لا تشارك كلمات المرور أو رموز التحقق، وتجنب التحويل المسبق إلى جهة لا تثق بها. احتفظ بالمحادثة وإثبات الدفع.</Text>
            </SectionCard>

            <SectionCard>
              <Text style={styles.sectionTitle}>معلومات البائع</Text>
              <Pressable
                accessibilityRole="button"
                disabled={!ad.user?.id}
                onPress={() => {
                  if (ad.user?.id) {
                    pushOnce({ pathname: '/profile/[id]', params: { id: ad.user.id } });
                  }
                }}
                style={styles.sellerRow}
              >
                <Avatar
                  uri={isAllowedMediaUrl(ad.user?.avatarUrl) ? ad.user?.avatarUrl : null}
                  name={ad.user?.name?.trim() || 'بائع'}
                  size="md"
                  style={styles.sellerAvatar}
                />
                <View style={styles.sellerInfo}>
                  <Text style={styles.sellerName}>{ad.user?.name?.trim() || 'بائع على MarketPlat'}</Text>
                  <Text style={styles.meta}>{ad.user?.city || ad.city || 'الموقع غير محدد'}</Text>
                </View>
                <AppIcon name="forward" size={20} color={colors.mutedSoft} />
              </Pressable>
              {ad.sellerProfile?.verified ? <Badge label="بائع موثّق" tone="success" /> : null}
              <Text style={styles.sellerNote}>
                يمكنك التواصل مع البائع عبر المراسلة داخل التطبيق.
              </Text>
              {!isOwner ? (
                <PrimaryButton
                  label="الإبلاغ عن الإعلان"
                  variant="ghost"
                  onPress={() =>
                    pushOnce({
                      pathname: '/report/[targetType]/[targetId]',
                      params: { targetType: 'ads', targetId: ad.id },
                    })
                  }
                />
              ) : null}
            </SectionCard>

            <SimilarAdsSection ad={ad} styles={styles} />
          </View>
        </>
      ) : null}
    </DetailScaffold>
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
      <Text style={styles.sectionTitle}>إعلانات مشابهة</Text>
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
  if (price === null || price === undefined || price === '') return 'السعر عند التواصل';
  const numericPrice = Number(price);
  if (!Number.isFinite(numericPrice)) return String(price);
  return formatMoney(numericPrice);
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({  pad: { gap: spacing.lg, marginTop: -28 },
  hero: { backgroundColor: colors.surface, borderRadius: radius.hero, padding: spacing.lg, gap: spacing.md, ...elevation.md },
  factRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  sellerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  pressed: { opacity: ux.pressedOpacity },
  similarRow: { gap: spacing.md, paddingHorizontal: 2, paddingVertical: spacing.xs },
  similarCard: { width: 132, gap: spacing.xs },
  similarImage: { width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.surface },
  similarImageFallback: { backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  similarTitle: { color: colors.ink, ...typography.caption },
  similarPrice: { color: colors.brand, ...typography.caption, fontWeight: fontWeights.bold },
  sellerAvatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  sellerInfo: { flex: 1, gap: spacing.xxs },
  price: { color: colors.brandDark, fontSize: fontSizes[30], fontWeight: '800', textAlign: 'right', letterSpacing: -0.3 },
  title: {
    color: colors.ink,
    fontSize: fontSizes[20],
    lineHeight: 28,
    fontWeight: fontWeights.bold,
    textAlign: 'right',
  },
  meta: { color: colors.muted, ...typography.caption, textAlign: 'right' },
  date: { color: colors.muted, ...typography.caption, textAlign: 'right' },
  sectionTitle: { color: colors.ink, ...typography.subtitle, textAlign: 'right' },
  description: {
    color: colors.ink,
    ...typography.body,
    lineHeight: 24,
    textAlign: 'right',
  },
  sellerName: { color: colors.ink, ...typography.bodyStrong, textAlign: 'right' },
  sellerNote: { color: colors.muted, ...typography.caption, textAlign: 'right', lineHeight: 19 },
});
