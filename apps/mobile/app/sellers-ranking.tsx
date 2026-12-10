import { memo, useCallback, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';

import { pushOnce } from '@/lib/navigation';
import { AppText as Text } from '@/components/ui/AppText';
import { Avatar, EmptyState, ErrorState, FilterChip, LoadingState, SectionCard, SectionHeader } from '@/components/ui';
import { PageList } from '@/components/ui/PageList';
import { RatingStars } from '@/components/ui/RatingStars';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
import { fetchSellerRanking, type RankedSeller } from '@/features/discovery/discovery.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';

const MEDALS = ['🥇', '🥈', '🥉'];

/** مدة رد مقروءة: دقائق تحت الساعة، ساعات تحت اليوم، ثم أيام. */
const formatResponseTime = (minutes?: number | null): string | null => {
  if (minutes == null || minutes <= 0) return null;
  if (minutes < 60) return `${Math.round(minutes)} د`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} س`;
  return `${Math.round(minutes / 1440)} يوم`;
};

/** شارة سرعة الرد — خلفية brandSoft موحدة في الصفوف والمنصة. */
function ResponseTimeBadge({ minutes }: { minutes?: number | null }) {
  const { colors } = useAppTheme();
  const label = formatResponseTime(minutes);
  if (!label) return null;
  return (
    <View style={{ alignSelf: 'flex-start', backgroundColor: colors.brandSoft, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
      <Text style={{ color: colors.brandOnSoft, fontSize: fontSizes[12], fontWeight: fontWeights.bold }}>يرد خلال ~{label}</Text>
    </View>
  );
}

/** عمود منصة التتويج: ميدالية + صورة + اسم + قاعدة بارتفاع يعكس المركز. */
function PodiumColumn({ seller, position, onOpen }: { seller: RankedSeller; position: 1 | 2 | 3; onOpen: (userId: string) => void }) {
  const { colors } = useAppTheme();
  const barHeight = position === 1 ? 64 : position === 2 ? 44 : 32;
  return (
    <SectionCard
      accessibilityLabel={`عرض ملف ${seller.displayName || 'بائع'}، المركز ${position}`}
      onPress={() => onOpen(seller.userId)}
      style={{ alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm }}
    >
      <Text style={{ fontSize: position === 1 ? 28 : 22 }}>{MEDALS[position - 1]}</Text>
      <Avatar uri={seller.avatarUrl} name={seller.displayName} size={position === 1 ? 'xl' : 'lg'} fallbackInitial="ب" />
      <Text tone="ink" strong size={12} numberOfLines={1} style={{ maxWidth: 88 }}>
        {seller.displayName || 'بائع'}
        {seller.verified ? <Text tone="success" strong>{' ✓'}</Text> : null}
      </Text>
      <ResponseTimeBadge minutes={seller.responseTimeMinutes} />
      <View style={{ width: 72, height: barHeight, backgroundColor: colors.brandSoft, borderTopLeftRadius: radius.md, borderTopRightRadius: radius.md, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: colors.brandOnSoft, fontWeight: fontWeights.bold, fontSize: fontSizes[16] }}>{seller.rank}</Text>
      </View>
    </SectionCard>
  );
}

const SellerRow = memo(function SellerRow({ seller, onOpen }: { seller: RankedSeller; onOpen: (userId: string) => void }) {
  const { colors } = useAppTheme();
  return (
    <SectionCard
      accessibilityLabel={`عرض ملف ${seller.displayName || 'بائع'}، الترتيب ${seller.rank}`}
      onPress={() => onOpen(seller.userId)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
    >
      <View style={{ width: 36, alignItems: 'center' }}>
        <Text style={{ fontWeight: fontWeights.bold, color: seller.rank <= 3 ? colors.brand : colors.muted, fontSize: fontSizes[16] }}>
          {seller.rank <= 3 ? MEDALS[seller.rank - 1] : `#${seller.rank}`}
        </Text>
      </View>
      <Avatar uri={seller.avatarUrl} name={seller.displayName} size="lg" fallbackInitial="ب" />
      <View style={{ flex: 1, gap: spacing.xs }}>
        <Text tone="ink" strong>
          {seller.displayName || 'بائع'}
          {seller.verified ? <Text tone="success" strong>{' ✓'}</Text> : null}
        </Text>
        <Text tone="muted" size={12}>
          {seller.city || 'الموقع غير محدد'} · {seller.activeAds} إعلان نشط
        </Text>
        <RatingStars score={seller.averageRating} count={seller.totalRatings} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Text tone="muted" size={12}>الثقة {Math.round(seller.trustScore)}</Text>
          <ResponseTimeBadge minutes={seller.responseTimeMinutes} />
        </View>
      </View>
    </SectionCard>
  );
});

const keyExtractor = (seller: RankedSeller) => seller.sellerProfileId;

export default function SellersRankingScreen() {
  const { data, loading, refreshing, error, reload } = useAsyncResource<RankedSeller[]>(
    (signal) => fetchSellerRanking(30, signal),
    { key: 'seller-ranking:30', tag: 'seller-ranking' },
  );
  const items = useMemo(() => data ?? [], [data]);
  const [selectedCity, setSelectedCity] = useState<string | null>(null);

  // المدن المتاحة مشتقة من الحمولة نفسها (لا فئة في الحمولة، فالتصفية بالمدينة فقط ممكنة دون خادم).
  const cities = useMemo(
    () => [...new Set(items.map((s) => s.city).filter((c): c is string => Boolean(c)))].sort((a, b) => a.localeCompare(b, 'ar')),
    [items],
  );
  const filtered = useMemo(
    () => (selectedCity ? items.filter((s) => s.city === selectedCity) : items),
    [items, selectedCity],
  );
  const podium = filtered.slice(0, 3);
  const rest = filtered.slice(3);

  const openSeller = useCallback((userId: string) => pushOnce({ pathname: '/profile/[id]', params: { id: userId } }), []);
  const renderItem = useCallback(({ item }: { item: RankedSeller }) => <SellerRow seller={item} onOpen={openSeller} />, [openSeller]);

  return (
    <PageList
      title="أفضل البائعين"
      refreshControl={
        <BrandRefreshControl
          refreshing={refreshing}
          onRefresh={() => void reload({ soft: true })}
        />
      }
      data={rest}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      header={
        <>
          <SectionHeader title="الترتيب" subtitle="يعتمد على التقييم والثقة وسرعة الرد والنشاط." />
          {loading ? <LoadingState message="جاري تحميل الترتيب…" /> : null}
          {error ? <ErrorState title="تعذر تحديث ترتيب البائعين" description={error} onAction={() => void reload()} /> : null}
          {!loading && !error && cities.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm, paddingBottom: spacing.xs }}>
              <FilterChip label="الكل" selected={selectedCity === null} onPress={() => setSelectedCity(null)} />
              {cities.map((city) => (
                <FilterChip key={city} label={city} selected={selectedCity === city} onPress={() => setSelectedCity(city)} />
              ))}
            </ScrollView>
          ) : null}
          {!loading && !error && items.length === 0 ? (
            <EmptyState title="لا يوجد ترتيب بعد" description="لا يوجد بائعون لديهم نشاط كافٍ للترتيب بعد." />
          ) : null}
          {!loading && !error && items.length > 0 && filtered.length === 0 ? (
            <EmptyState title="لا يوجد بائعون في هذه المدينة" description="جرّب مدينة أخرى من الأعلى." />
          ) : null}
          {!loading && !error && podium.length > 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: spacing.sm }}>
              {podium[1] ? <PodiumColumn seller={podium[1]} position={2} onOpen={openSeller} /> : <View style={{ width: 104 }} />}
              <PodiumColumn seller={podium[0]} position={1} onOpen={openSeller} />
              {podium[2] ? <PodiumColumn seller={podium[2]} position={3} onOpen={openSeller} /> : <View style={{ width: 104 }} />}
            </View>
          ) : null}
        </>
      }
    />
  );
}
