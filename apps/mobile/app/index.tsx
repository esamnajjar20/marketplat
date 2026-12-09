
import { useAppTheme } from '@/theme/ThemeProvider';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { readRecentlyViewedAds, type RecentlyViewedAd } from '@/features/ads/recently-viewed';

import { pushOnce } from '@/lib/navigation';
import { FlatList, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { SkeletonList } from '@/components/ui';

import { ScreenFrame } from '@/components/ui/ScreenFrame';

import { useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import HomeCommunitySections from '@/features/discovery/HomeCommunitySections';
import HomeMarketplaceSections from '@/features/discovery/HomeMarketplaceSections';

import { marketListPerf } from '@/lib/listPerformance';

import { deferToIdle } from '@/lib/idle';

import { runWhenScrollIdle, withScrollActivity } from '@/lib/scrollActivity';

import { useHomeAds } from '@/features/discovery/useHomeAds';

import { useHomeScreenState } from '@/features/discovery/useHomeScreenState';
import { useOnlineResync } from '@/lib/useOnlineResync';

import { type HomeListRow, HomeSearchHeader, HomeAdsHeader, HomeAdGridRow, HomeAdsFooter, HomeRowSeparator, HomeRecentlyViewed, buildHomeListRows, homeRowKey, createThemeStyles } from '@/features/discovery/HomeScreenParts';
const HOME_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 1 } as const;

/** تأخير بسيط بعد استقرار الإعلانات قبل تركيب الأقسام الثانوية (بعد أول رسم + تفاعلات). */
const SECONDARY_SECTIONS_DELAY_MS = 300;

/** الأقسام الثقيلة memo: لا تُعاد عند كل حرف يُكتب في البحث. */
const MemoHomeCommunitySections = memo(HomeCommunitySections);
const MemoHomeMarketplaceSections = memo(HomeMarketplaceSections);

/**
 * Home — orchestration only.
 * State: useHomeScreenState (search/filters/sort/favorites)
 * Data: useHomeAds, plus lazy-mounted marketplace/community sections.
 * كل كتلة مرئية مكوّن memo مستقل: الكتابة في البحث لا تُعيد رسم carousel أو الأقسام.
 */
export default function HomeScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { isRestoring } = useAuthStatus();
  const [sectionsVisible, setSectionsVisible] = useState(false);
  const [sectionsReady, setSectionsReady] = useState(false);
  const [sectionsRefreshKey, setSectionsRefreshKey] = useState(0);

  const {
    query,
    setQuery,
    clearSearch,
    showFilters,
    setShowFilters,
    cityInput,
    setCityInput,
    minPriceInput,
    setMinPriceInput,
    maxPriceInput,
    setMaxPriceInput,
    filters,
    filterError,
    applyFilters,
    clearFilters,
    sortBy,
    setSortBy,
    sortOrder,
    setSortOrder,
    favoriteIds,
    toggleFavorite,
  } = useHomeScreenState();

  const submitHomeSearch = useCallback(() => {
    const term = query.trim();
    pushOnce(term ? `/search?q=${encodeURIComponent(term)}` : '/search');
  }, [query]);

  const {
    ads,
    loading,
    refreshing,
    errorMessage,
    adsSavedAt,
    adsFromCache,
    page,
    totalPages,
    loadingMore,
    loadMoreError,
    failedImageIds,
    loadAds,
    loadMoreAds,
    markImageFailed,
  } = useHomeAds({
    search: '',
    filters,
    sort: { sortBy, sortOrder },
  });

  // إعادة القراءة عند كل عودة للشاشة حتى يظهر الإعلان الذي فُتح للتو؛ بلا سجل لا يُدرج الصف (لا فراغ).
  const [recentlyViewed, setRecentlyViewed] = useState<RecentlyViewedAd[]>([]);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void readRecentlyViewedAds().then((rows) => { if (active) setRecentlyViewed(rows); });
      return () => { active = false; };
    }, []),
  );
  // صفوف الشبكة تُبنى من الإعلانات (إعلانان في الصف) حتى تبقى البطاقات virtualized.
  const listRows = useMemo(
    () => buildHomeListRows(ads, recentlyViewed.length > 0),
    [ads, recentlyViewed.length],
  );

  const loadAdsRef = useRef(loadAds);
  useEffect(() => {
    loadAdsRef.current = loadAds;
  }, [loadAds]);

  // إعادة التحميل بعد عودة الاتصال لا تحدث أثناء تمرير المستخدم (تجنّب setState كبير أثناء الزخم).
  const resyncPublic = useCallback(() => {
    runWhenScrollIdle(() => {
      void loadAdsRef.current(true);
    });
  }, []);
  useOnlineResync(resyncPublic);

  // لا تُركَّب الأقسام الثانوية (وطلباتها) إلا بعد أن يصل المستخدم إليها فعلًا...
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: Array<{ item: HomeListRow }> }) => {
      if (viewableItems.some((token) => (token.item as HomeListRow | undefined)?.type === 'sections')) {
        setSectionsVisible(true);
      }
    },
    [],
  );

  // ...وبعد أن تستقر الإعلانات (الأولوية لـ Home Ads) + مهلة قصيرة بعد أول رسم.
  useEffect(() => {
    if (!sectionsVisible || loading || sectionsReady) return;
    return deferToIdle(() => setSectionsReady(true), { delayMs: SECONDARY_SECTIONS_DELAY_MS });
  }, [sectionsVisible, loading, sectionsReady]);

  // معالجات ثابتة الهوية لبطاقات الـ carousel (memo).
  const toggleFavoriteRef = useRef(toggleFavorite);
  toggleFavoriteRef.current = toggleFavorite;
  const openAd = useCallback((id: string) => pushOnce(`/ads/${encodeURIComponent(id)}`), []);
  const onToggleFavorite = useCallback((id: string) => { void toggleFavoriteRef.current(id); }, []);
  // تحميل تلقائي للصفحة التالية عند الاقتراب من نهاية القائمة (كان onEndReached يمرَّر للشبكة ولا يُستعمل).
  const onAdsEndReached = useCallback(() => {
    if (!loading && !refreshing && !loadingMore && !errorMessage && ads.length > 0 && page < totalPages) {
      void loadMoreAds();
    }
  }, [loading, refreshing, loadingMore, errorMessage, ads.length, page, totalPages, loadMoreAds]);
  const onRefresh = useCallback(() => {
    if (sectionsReady) setSectionsRefreshKey((value) => value + 1);
    void loadAds(true);
  }, [sectionsReady, loadAds]);

  const renderItem = useCallback(({ item }: { item: HomeListRow }) => {
    if (item.type === 'adsRow') {
      return (
        <HomeAdGridRow
          pair={item.pair}
          favoriteIds={favoriteIds}
          failedImageIds={failedImageIds}
          onOpenAd={openAd}
          onToggleFavorite={onToggleFavorite}
          onImageError={markImageFailed}
        />
      );
    }

    if (item.type === 'header') {
      return (
        <HomeSearchHeader
          user={user}
          isRestoring={isRestoring}
          query={query}
          onChangeQuery={setQuery}
          onSubmit={submitHomeSearch}
          onClear={clearSearch}
        />
      );
    }

    if (item.type === 'recentlyViewed') {
      return <HomeRecentlyViewed items={recentlyViewed} onOpenAd={openAd} />;
    }

    if (item.type === 'adsHeader') {
      return (
        <HomeAdsHeader
          showFilters={showFilters}
          setShowFilters={setShowFilters}
          cityInput={cityInput}
          setCityInput={setCityInput}
          minPriceInput={minPriceInput}
          setMinPriceInput={setMinPriceInput}
          maxPriceInput={maxPriceInput}
          setMaxPriceInput={setMaxPriceInput}
          filterError={filterError}
          applyFilters={applyFilters}
          clearFilters={clearFilters}
          sortBy={sortBy}
          setSortBy={setSortBy}
          setSortOrder={setSortOrder}
        />
      );
    }

    if (item.type === 'sections') {
      if (!sectionsReady) {
        // قبل الوصول: عنصر 1px لا يكلّف شيئًا. بعد الوصول وقبل الجاهزية: هيكل تحميل ثابت الارتفاع.
        return sectionsVisible ? (
          <View style={styles.sectionsSkeleton} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <SkeletonList count={2} />
          </View>
        ) : (
          <View style={styles.deferredSectionsPlaceholder} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
        );
      }
      return (
        <View style={styles.sectionsBlock}>
          <MemoHomeCommunitySections />
          <MemoHomeMarketplaceSections refreshKey={sectionsRefreshKey} />
        </View>
      );
    }

    // Footer: cache status, loading/error states, and pagination controls.
    return (
      <HomeAdsFooter
        adsSavedAt={adsSavedAt}
        adsFromCache={adsFromCache}
        loading={loading}
        errorMessage={errorMessage}
        adsCount={ads.length}
        page={page}
        totalPages={totalPages}
        loadingMore={loadingMore}
        loadMoreError={loadMoreError}
        loadAds={loadAds}
        loadMoreAds={loadMoreAds}
      />
    );
  }, [
    ads, favoriteIds, failedImageIds, recentlyViewed, openAd, onToggleFavorite, markImageFailed,
    user, isRestoring, query, setQuery, submitHomeSearch, clearSearch,
    showFilters, setShowFilters, cityInput, setCityInput, minPriceInput, setMinPriceInput, maxPriceInput, setMaxPriceInput,
    filterError, applyFilters, clearFilters, sortBy, setSortBy, setSortOrder,
    sectionsReady, sectionsVisible, sectionsRefreshKey, styles,
    adsSavedAt, adsFromCache, loading, errorMessage, page, totalPages, loadingMore, loadMoreError, loadAds, loadMoreAds,
  ]);

  // extraData يضمن إعادة رسم الصفوف المتأثرة فقط عند تغيّر هذه القيم (مرجع ثابت بين الـ renders).
  const listExtraData = useMemo(() => ({
    sectionsVisible, sectionsReady, sectionsRefreshKey, ads, favoriteIds, failedImageIds, loading, refreshing, loadingMore,
    loadMoreError, errorMessage, adsSavedAt, adsFromCache, page, totalPages, query, showFilters, cityInput, minPriceInput, maxPriceInput,
    filterError, sortBy, user, isRestoring,
  }), [
    sectionsVisible, sectionsReady, sectionsRefreshKey, ads, favoriteIds, failedImageIds, loading, refreshing, loadingMore,
    loadMoreError, errorMessage, adsSavedAt, adsFromCache, page, totalPages, query, showFilters, cityInput, minPriceInput, maxPriceInput,
    filterError, sortBy, user, isRestoring,
  ]);

  return (
    <ScreenFrame keyboardAvoiding>
      <FlatList
        data={listRows}
        extraData={listExtraData}
        keyExtractor={homeRowKey}
        {...marketListPerf}
        {...homeScrollHandlers}
        viewabilityConfig={HOME_VIEWABILITY_CONFIG}
        onViewableItemsChanged={onViewableItemsChanged}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<BrandRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ItemSeparatorComponent={HomeRowSeparator}
        renderItem={renderItem}
        onEndReached={onAdsEndReached}
        onEndReachedThreshold={0.45}
      />
    </ScreenFrame>
  );
}

/** تتبّع نشاط التمرير للرئيسية (لتأجيل الأعمال الثانوية أثناء الزخم). */
const homeScrollHandlers = withScrollActivity({});

