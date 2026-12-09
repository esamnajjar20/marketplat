import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { fetchServiceListing, getCachedServiceListing, type ServiceListing } from '@/features/services/services.api';
import { useAuthUser } from '@/features/auth/AuthContext';
import { Badge, DetailScaffold, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { ShareButton } from '@/components/ui/ShareButton';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { fontSizes, elevation, radius, spacing, typography, fontWeights } from '@/theme/tokens';
import { MediaGallery } from '@/components/ui/MediaGallery';
import { FavoriteButton } from '@/components/ui/FavoriteButton';
import { RatingStars } from '@/components/ui/RatingStars';
import { showToast } from '@/lib/toast';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { canRequestService, serviceAvailabilityLabel } from '@/features/services/service-availability';


function serviceAttributeLabel(field: import('@/features/services/services.api').ServiceTypeListingField, value: unknown): string {
  if (field.type === 'BOOLEAN') return value === true ? 'نعم' : value === false ? 'لا' : String(value);
  if (field.type === 'SELECT') {
    const selected = field.options?.find((option) => String(option.value) === String(value));
    return selected?.labelAr || selected?.label || String(value);
  }
  if (field.type === 'MULTI_SELECT' && Array.isArray(value)) {
    const options = new Map((field.options ?? []).map((option) => [String(option.value), option.labelAr || option.label || String(option.value)]));
    return value.map((entry) => options.get(String(entry)) || String(entry)).join('، ');
  }
  return String(value);
}

function serviceAttributeRows(item: ServiceListing) {
  const attributes = item.attributes ?? {};
  return (item.serviceType?.fields ?? []).filter((field) => {
    const value = attributes[field.key];
    return field.scope === 'LISTING' && field.isActive !== false && field.showOnPage === true
      && value !== undefined && value !== null && value !== ''
      && !(Array.isArray(value) && value.length === 0);
  });
}

function formatPrice(item: ServiceListing): string {
  if (item.pricingType === 'NEGOTIABLE' || item.price == null) return 'السعر عند الاتفاق';
  const amount = Number(item.price);
  if (!Number.isFinite(amount)) return 'السعر عند الاتفاق';
  const base = formatMoney(amount);
  return item.pricingType === 'STARTING_FROM' ? `${base} وما فوق` : base;
}

function locationLabel(value?: string | null): string | null {
  if (value === 'REMOTE') return 'عن بُعد';
  if (value === 'AT_CUSTOMER') return 'في موقع العميل';
  if (value === 'AT_PROVIDER') return 'في موقع مقدم الخدمة';
  return null;
}

function Fact({ icon, text, colors }: { icon: GlyphName; text: string; colors: ColorPalette }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surfaceSecondary, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: 7 }}>
      <AppIcon name={icon} size={14} color={colors.muted} />
      <Text style={{ color: colors.inkSecondary, fontSize: fontSizes[12], fontWeight: fontWeights.medium }}>{text}</Text>
    </View>
  );
}

export default function ServiceDetailScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuthUser();
  // كاش أولاً ثم الشبكة؛ تبقى النسخة المخزنة ظاهرة إن فشلت الشبكة.
  const resource = useAsyncResource<ServiceListing>(
    () => (id ? fetchServiceListing(id) : Promise.reject(new Error('رابط الخدمة غير مكتمل.'))),
    {
      key: id ?? '',
      manual: !id,
      tag: 'service-detail',
      readCached: () => (id ? getCachedServiceListing(id) : Promise.resolve(null)),
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل الخدمة.'),
    },
  );
  const { data: item, loading, reload } = resource;
  const error = !id ? 'رابط الخدمة غير مكتمل.' : resource.error;
  const load = reload;

  const provider =
    item?.provider?.businessName ||
    item?.provider?.sellerProfile?.displayName ||
    'مقدم خدمة';


  const images = item?.images?.filter((uri) => /^(https?:|file:|content:)/i.test(uri)).slice(0, 10) ?? [];
  const isOwnService = Boolean(user?.id && item?.provider?.sellerProfile?.userId === user.id);

  const availability = item?.provider?.availabilityStatus;
  const footer = item && !isOwnService && canRequestService(availability) ? (
    <PrimaryButton
      label="اطلب هذه الخدمة"
      onPress={() => {
        if (!user) {
          showToast('تسجيل الدخول مطلوب', 'سجّل الدخول أولًا لإرسال طلب خدمة.', 'info', {
            label: 'تسجيل الدخول',
            onPress: () => pushOnce('/login'),
          });
          return;
        }
        pushOnce({
          pathname: '/service-requests',
          params: { listingId: item.id, listingTitle: item.title },
        });
      }}
    />
  ) : null;

  const providerProfile = item?.provider?.sellerProfile;
  const providerRatings = providerProfile?.totalRatings ?? 0;
  const statusLabel = serviceAvailabilityLabel(availability);
  return (
    <DetailScaffold
      title="تفاصيل الخدمة"
      right={item ? (
        <View style={styles.headerActions}>
          <FavoriteButton iconOnly entityType="services" entityId={item.id} label="الخدمة" />
          <ShareButton resource="services" id={item.id} title={item.title} iconOnly />
        </View>
      ) : undefined}
      loading={loading}
      loadingMessage="جاري تحميل التفاصيل…"
      error={error || (!loading && !item ? 'الخدمة غير متاحة.' : null)}
      onRetry={id ? () => { void load(); } : undefined}
      errorRetryable={Boolean(error)}
      footer={footer}
    >
      {item ? (
        <>
          {resource.stale ? <View style={styles.pad}><Notice>تعذر التحديث، نعرض آخر نسخة محفوظة.</Notice></View> : null}
          <MediaGallery images={images} title={item.title} />
          <View style={styles.pad}>
            <View style={styles.hero}>
              <Text style={styles.price}>{formatPrice(item)}</Text>
              <Text style={styles.title}>{item.title}</Text>
              <View style={styles.factRow}>
                {item.category?.nameAr || item.category?.name ? <Fact icon="tag" text={item.category?.nameAr || item.category?.name || ''} colors={colors} /> : null}
                {item.durationEstimate ? <Fact icon="time" text={item.durationEstimate} colors={colors} /> : null}
                {locationLabel(item.serviceLocation) ? <Fact icon="pin" text={locationLabel(item.serviceLocation) || ''} colors={colors} /> : null}
                <Fact icon={availability === 'AVAILABLE' ? 'check' : 'warning'} text={statusLabel} colors={colors} />
              </View>
              {availability === 'BUSY' ? <Text style={styles.meta}>مقدم الخدمة مشغول حاليًا؛ قد يتأخر الرد على طلبك.</Text> : null}
              {availability === 'UNAVAILABLE' ? <Text style={styles.meta}>لا يستقبل مقدم الخدمة طلبات جديدة حاليًا.</Text> : null}
              {isOwnService ? <Text style={styles.meta}>هذه خدمتك؛ لا يمكنك طلبها من حسابك.</Text> : null}
            </View>

            <SectionCard>
              <Text style={styles.sectionTitle}>معلومات مقدم الخدمة</Text>
              <Pressable
                accessibilityRole="button"
                disabled={!item.provider?.id}
                onPress={() => { if (item.provider?.id) pushOnce({ pathname: '/service-providers/[id]', params: { id: item.provider.id } }); }}
                style={styles.providerRow}
              >
                <View style={styles.providerAvatar}>
                  <Text style={styles.providerAvatarText}>{(provider.trim() || 'م').charAt(0)}</Text>
                </View>
                <View style={styles.providerInfo}>
                  <Text style={styles.providerName}>{provider}</Text>
                  {providerRatings > 0 ? <RatingStars score={providerProfile?.averageRating} count={providerRatings} /> : null}
                </View>
                <AppIcon name="forward" size={20} color={colors.mutedSoft} />
              </Pressable>
              {providerProfile?.verified ? <Badge label="مقدم موثّق" tone="success" /> : null}
              {providerProfile?.id ? <Pressable accessibilityRole="link" onPress={() => pushOnce({ pathname: '/service-reviews', params: { sellerProfileId: providerProfile.id } })}><View style={styles.reviewsLink}><Text style={styles.reviewsLinkText}>قراءة التقييمات</Text><AppIcon name="forward" size={16} color={colors.brand} /></View></Pressable> : null}
              {!isOwnService ? <PrimaryButton label="الإبلاغ عن الخدمة" variant="ghost" onPress={() => pushOnce({ pathname: '/report/[targetType]/[targetId]', params: { targetType: 'services', targetId: item.id } })} /> : null}
            </SectionCard>

            {serviceAttributeRows(item).length ? (
              <SectionCard>
                <Text style={styles.sectionTitle}>معلومات الخدمة{item.serviceType?.nameAr ? ` · ${item.serviceType.nameAr}` : ''}</Text>
                {serviceAttributeRows(item).map((field) => (
                  <View key={field.id} style={styles.attributeRow}>
                    <Text style={styles.attributeLabel}>{field.pageLabelAr || field.labelAr || field.key}</Text>
                    <Text style={styles.attributeValue}>{serviceAttributeLabel(field, item.attributes?.[field.key])}</Text>
                  </View>
                ))}
              </SectionCard>
            ) : null}

            <SectionCard>
              <Text style={styles.sectionTitle}>وصف الخدمة</Text>
              <Text style={styles.description}>
                {item.description?.trim() || 'لم يضف مقدم الخدمة وصفًا تفصيليًا.'}
              </Text>
            </SectionCard>

            <SectionCard>
              <Text style={styles.sectionTitle}>قبل إرسال الطلب</Text>
              <Text style={styles.description}>
                اكتب احتياجك بوضوح داخل الطلب. إرسال الطلب لا يعني تأكيد الحجز أو الاتفاق على السعر؛
                انتظر رد مقدم الخدمة.
              </Text>
            </SectionCard>
          </View>
        </>
      ) : null}
    </DetailScaffold>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  pad: { paddingHorizontal: spacing.lg, gap: spacing.lg, marginTop: -28 },
  hero: { backgroundColor: colors.surface, borderRadius: 24, padding: spacing.lg, gap: spacing.md, ...elevation.md },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: {
    fontSize: fontSizes[20],
    fontWeight: fontWeights.bold,
    color: colors.ink,
    textAlign: 'right',
    lineHeight: 28,
  },
  price: {
    fontSize: fontSizes[30],
    fontWeight: '800',
    color: colors.brandDark,
    textAlign: 'right',
    letterSpacing: -0.3,
  },
  factRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  meta: { ...typography.caption, color: colors.muted, textAlign: 'right' },
  sectionTitle: { ...typography.subtitle, color: colors.ink, textAlign: 'right' },
  providerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  providerAvatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  providerAvatarText: { color: colors.brandDark, fontSize: fontSizes[20], fontWeight: fontWeights.bold },
  providerInfo: { flex: 1, gap: spacing.xxs },
  providerName: { color: colors.ink, ...typography.bodyStrong, textAlign: 'right' },
  reviewsLink: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  reviewsLinkText: { color: colors.brand, ...typography.bodyStrong, textAlign: 'right' },
  attributeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  attributeLabel: { ...typography.caption, color: colors.muted, flex: 1, textAlign: 'right' },
  attributeValue: { ...typography.bodyStrong, color: colors.ink, flex: 1, textAlign: 'left' },
  description: {
    ...typography.body,
    color: colors.ink,
    lineHeight: 24,
    textAlign: 'right',
  },
});
