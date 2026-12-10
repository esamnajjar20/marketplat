import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { EmptyState, ErrorState, LoadingState, Notice, SectionHeader } from '@/components/ui';
import { fetchPublicCategories, flattenPublicCategories } from '@/features/categories/categories.api';
import { fetchProductCategories } from '@/features/commerce/commerce.api';
import { fetchServiceCategoryOptions } from '@/features/services/services.api';
import { searchMarketplace, type SearchResult } from '@/features/discovery/discovery.api';
import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { elevation, fontSizes, radius, sizes, spacing, typography, ux, fontWeights, insets } from '@/theme/tokens';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { useLocalSearchParams, useFocusEffect } from 'expo-router';
import { goBack, pushOnce } from '@/lib/navigation';
import { types, conditions, sorts, firstParam, routeFor, type SearchCategoryOption, type SearchFilters } from '@/features/discovery/search-options';
import { recordRecentSearch, readRecentSearches, clearRecentSearches, type RecentSearch } from '@/features/discovery/recent-searches';
import { COPY } from '@/lib/copy';
import { resultCountLabel } from '@/lib/result-count';
import { ActiveFilterTags } from '@/components/search/ActiveFilterTags';
import { activeFilterTags, hasSearchCriterion, suggestRecentSearches, withoutFilter, type ActiveFilterTag } from '@/components/search/active-filter-tags';
import { CategoryBrowseGrid } from '@/components/search/CategoryBrowseGrid';
import { SearchResultCard } from '@/components/search/SearchResultCard';
import { SortBar } from '@/components/search/SortBar';
import type { PublicCategory } from '@/features/categories/categories.api';

function Chip({
  label,
  selected,
  onPress,
  filled,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  filled?: boolean;
}) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected && (filled ? styles.chipFilled : styles.chipSelected),
        pressed && styles.pressed,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.chipText,
          selected && (filled ? styles.chipTextFilled : styles.chipTextSelected),
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** FlashList لا يدعم gap: الفاصل يعادل gap(md) + separator(sm) السابقين. */
function ResultSeparator() {
  return <View style={{ height: spacing.md + spacing.sm }} />;
}

export default function SearchScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{
    q?: string | string[];
    categoryId?: string | string[];
    type?: string | string[];
    city?: string | string[];
    minPrice?: string | string[];
    maxPrice?: string | string[];
    condition?: string | string[];
  }>();
  const initialQ = firstParam(params.q);
  const initialTypeParam = firstParam(params.type);
  const initialCategoryId = firstParam(params.categoryId);
  const initialCity = firstParam(params.city);
  const initialMinPrice = firstParam(params.minPrice);
  const initialMaxPrice = firstParam(params.maxPrice);
  const initialCondition = firstParam(params.condition);

  const [query, setQuery] = useState(initialQ || '');
  const [hasSearched, setHasSearched] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const initialType: (typeof types)[number]['value'] = types.some((entry) => entry.value === initialTypeParam)
    ? (initialTypeParam as (typeof types)[number]['value'])
    : 'all';
  const [type, setType] = useState<(typeof types)[number]['value']>(initialType);
  const [sort, setSort] = useState<(typeof sorts)[number]['value']>('relevance');
  const [city, setCity] = useState(initialCity || '');
  const [minPrice, setMinPrice] = useState(initialMinPrice || '');
  const [maxPrice, setMaxPrice] = useState(initialMaxPrice || '');
  const [condition, setCondition] = useState<(typeof conditions)[number]['value']>(
    conditions.some((entry) => entry.value === initialCondition)
      ? (initialCondition as (typeof conditions)[number]['value'])
      : '',
  );
  const [categoryId, setCategoryId] = useState(initialCategoryId || '');
  const [categories, setCategories] = useState<SearchCategoryOption[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [categoriesError, setCategoriesError] = useState('');
  const [categoryRetry, setCategoryRetry] = useState(0);
  const [submittedFilters, setSubmittedFilters] = useState<SearchFilters | null>(null);
  const [validationError, setValidationError] = useState('');
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>([]);
  const [browseCategories, setBrowseCategories] = useState<PublicCategory[]>([]);
  // تصنيفات الاستكشاف للحالة الخاملة: تُجلب مرة واحدة (ذاكرة مؤقتة داخل fetchPublicCategories).
  useEffect(() => {
    let active = true;
    void fetchPublicCategories()
      .then((tree) => { if (active) setBrowseCategories(tree.slice(0, 8)); })
      .catch(() => { /* الاستكشاف اختياري: الفشل يخفي الشبكة فقط */ });
    return () => { active = false; };
  }, []);
  // إعادة قراءة السجل عند كل عودة للشاشة لالتقاط ما سُجّل في جلسات البحث الأخيرة.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void readRecentSearches().then((rows) => { if (active) setRecentSearches(rows); });
      return () => { active = false; };
    }, []),
  );
  const applyRecentSearch = useCallback((f: SearchFilters) => {
    Keyboard.dismiss();
    setShowAdvanced(false);
    setQuery(f.query);
    setType(f.type);
    setSort(f.sort);
    setCity(f.city);
    setCategoryId(f.categoryId);
    setMinPrice(f.minPrice);
    setMaxPrice(f.maxPrice);
    setCondition(f.condition);
    setValidationError('');
    setHasSearched(true);
    setSubmittedFilters(f);
  }, []);
  const initialSearchTriggered = useRef(false);

  const searchList = usePaginatedList<SearchResult>({
    key: submittedFilters ? JSON.stringify(submittedFilters) : 'marketplace-search:idle',
    pageSize: 20,
    enabled: Boolean(submittedFilters),
    fetchPage: async (page, signal) => {
      if (!submittedFilters) return { items: [], meta: { page: 1, totalPages: 1, total: 0 } };
      const min = submittedFilters.minPrice.trim()
        ? Number(normalizeNumericInput(submittedFilters.minPrice))
        : undefined;
      const max = submittedFilters.maxPrice.trim()
        ? Number(normalizeNumericInput(submittedFilters.maxPrice))
        : undefined;
      const result = await searchMarketplace({
        q: submittedFilters.query,
        type: submittedFilters.type,
        sort: submittedFilters.sort,
        city: submittedFilters.city,
        categoryId: submittedFilters.categoryId || undefined,
        minPrice: min,
        maxPrice: max,
        condition:
          submittedFilters.type === 'ads'
            ? submittedFilters.condition || undefined
            : undefined,
        page,
        limit: 20,
        signal,
      });
      return {
        items: result.items,
        meta: { page: result.page, totalPages: result.totalPages, total: result.total },
      };
    },
    getItemKey: (item) => `${item.type}:${item.id}`,
  });

  const items = searchList.items;
  const page = searchList.page;
  const totalPages = searchList.totalPages;
  const total = searchList.totalCount;
  const loading = searchList.loading || searchList.refreshing;
  const more = searchList.loadingMore;
  const error = validationError || searchList.error || '';

  useEffect(() => {
    let active = true;
    setCategories([]);
    setCategoriesError('');
    if (type === 'all' || type === 'stores') {
      setCategoriesLoading(false);
      return () => { active = false; };
    }

    setCategoriesLoading(true);
    const request = type === 'ads'
      ? fetchPublicCategories({ forceRefresh: categoryRetry > 0 }).then((items) => flattenPublicCategories(items))
      : type === 'products'
        ? fetchProductCategories()
        : fetchServiceCategoryOptions();

    void request
      .then((items) => {
        if (!active) return;
        setCategories(items.map((item) => ({ id: item.id, name: item.name, nameAr: item.nameAr ?? null })));
      })
      .catch((error) => {
        if (!active) return;
        setCategories([]);
        setCategoriesError(error instanceof Error && error.message ? error.message : 'تعذر تحميل تصنيفات هذا النوع.');
      })
      .finally(() => {
        if (active) setCategoriesLoading(false);
      });

    return () => { active = false; };
  }, [type, categoryRetry]);

  const refreshSearchList = searchList.refresh;

  const runSearch = useCallback((override?: Partial<SearchFilters>) => {
    const filters: SearchFilters = {
      query,
      type,
      sort,
      city,
      categoryId,
      minPrice: normalizeNumericInput(minPrice),
      maxPrice: normalizeNumericInput(maxPrice),
      condition,
      ...override,
    };
    // Categories only exist for ads/products/services; a category id left over from the URL must not
    // silently filter an "all" or "stores" search (and must not be counted as an active filter).
    if (!['ads', 'products', 'services'].includes(filters.type as string)) filters.categoryId = '';
    if (filters.type !== 'ads') filters.condition = '';
    if (!hasSearchCriterion(filters)) {
      setValidationError('أدخل كلمة للبحث أو اختر تصنيفًا أو فلترًا أولًا.');
      setSubmittedFilters(null);
      return;
    }
    const min = filters.minPrice.trim()
      ? Number(normalizeNumericInput(filters.minPrice))
      : undefined;
    const max = filters.maxPrice.trim()
      ? Number(normalizeNumericInput(filters.maxPrice))
      : undefined;
    if (
      (min !== undefined && (!Number.isFinite(min) || min < 0)) ||
      (max !== undefined && (!Number.isFinite(max) || max < 0)) ||
      (min !== undefined && max !== undefined && min > max)
    ) {
      setValidationError('تحقق من نطاق السعر؛ يجب أن يكون السعر الأدنى أقل من الأعلى.');
      setSubmittedFilters(null);
      return;
    }
    Keyboard.dismiss();
    setShowAdvanced(false);
    setValidationError('');
    setHasSearched(true);
    // مزامنة الحالة فورًا حتى تظهر العملية في السجل إذا عاد المستخدم للحالة الفارغة بلا مغادرة الشاشة.
    void recordRecentSearch(filters).then(() => readRecentSearches().then(setRecentSearches));
    if (JSON.stringify(filters) === JSON.stringify(submittedFilters)) {
      void refreshSearchList();
    } else {
      setSubmittedFilters(filters);
    }
  }, [
    query,
    type,
    sort,
    city,
    categoryId,
    minPrice,
    maxPrice,
    condition,
    submittedFilters,
    refreshSearchList,
  ]);

  useEffect(() => {
    if (
      !initialSearchTriggered.current &&
      (initialQ?.trim() ||
        initialType !== 'all' ||
        initialCategoryId ||
        initialCity?.trim() ||
        initialMinPrice?.trim() ||
        initialMaxPrice?.trim() ||
        initialCondition)
    ) {
      initialSearchTriggered.current = true;
      runSearch();
    }
  }, [
    runSearch,
    initialQ,
    initialType,
    initialCategoryId,
    initialCity,
    initialMinPrice,
    initialMaxPrice,
    initialCondition,
  ]);

  const clearFilters = useCallback(() => {
    setQuery('');
    setType('all');
    setSort('relevance');
    setCity('');
    setMinPrice('');
    setMaxPrice('');
    setCondition('');
    setCategoryId('');
    setSubmittedFilters(null);
    setHasSearched(false);
    setValidationError('');
  }, []);

  // إزالة فلتر واحد من الوسم: يصفّر الحقل ويعيد البحث؛ إن لم يبق معيار عاد للحالة الخاملة.
  const removeFilterTag = useCallback((key: ActiveFilterTag['key']) => {
    if (!submittedFilters) return;
    const next = withoutFilter(submittedFilters, key);
    if (key === 'type') { setType('all'); setCategoryId(''); setCondition(''); }
    if (key === 'sort') setSort('relevance');
    if (key === 'city') setCity('');
    if (key === 'price') { setMinPrice(''); setMaxPrice(''); }
    if (key === 'condition') setCondition('');
    if (key === 'category') setCategoryId('');
    if (!hasSearchCriterion(next)) {
      setSubmittedFilters(null);
      setHasSearched(false);
      setValidationError('');
      return;
    }
    runSearch(next);
  }, [submittedFilters, runSearch]);

  const suggestions = !showAdvanced && query.trim() !== submittedFilters?.query.trim()
    ? suggestRecentSearches(query, recentSearches)
    : [];
  const selectedCategory = categories.find((category) => category.id === submittedFilters?.categoryId);

  const activeFilterCount = [
    type !== 'all',
    Boolean(city.trim()),
    Boolean(minPrice.trim() || maxPrice.trim()),
    Boolean(condition),
    Boolean(categoryId) && (type === 'ads' || type === 'products' || type === 'services'),
    sort !== 'relevance',
  ].filter(Boolean).length;

  const listHeader = (
    <View style={styles.headerBlock}>
      {/* رأس الصفحة */}
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          onPress={() => goBack()}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
        >
          <AppIcon name="back" size={22} color={colors.brandOnSoft} />
        </Pressable>
        <View style={styles.titleCol}>
          <Text accessibilityRole="header" style={styles.title}>
            البحث
          </Text>
          <Text style={styles.subtitle}>إعلانات · منتجات · متاجر · خدمات</Text>
        </View>
      </View>

      {/* شريط البحث */}
      <View style={styles.searchBox}>
        <AppIcon name="search" size={18} color={colors.muted} />
        <TextInput
          allowFontScaling
          maxFontSizeMultiplier={1.3}
          accessibilityLabel="البحث في السوق"
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void runSearch()}
          placeholder="ماذا تبحث عنه؟"
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          style={styles.searchInput}
          textAlign="right"
        />
        {query.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="مسح البحث"
            onPress={() => setQuery('')}
            hitSlop={8}
            style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
          >
            <AppIcon name="close" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تنفيذ البحث"
          onPress={() => void runSearch()}
          style={({ pressed }) => [styles.searchBtn, pressed && styles.pressed]}
        >
          <Text style={styles.searchBtnText}>بحث</Text>
        </Pressable>
      </View>

      {suggestions.length > 0 ? (
        <View style={styles.recentBlock}>
          <SectionHeader title="اقتراحات من سجل البحث" />
          {suggestions.map((suggestion) => (
            <Pressable key={suggestion} accessibilityRole="button" accessibilityLabel={`البحث عن ${suggestion}`} onPress={() => {
              setQuery(suggestion);
              runSearch({ query: suggestion });
            }} style={({ pressed }) => [styles.recentRow, pressed && styles.pressed]}>
              <AppIcon name="search" size={18} color={colors.muted} />
              <Text numberOfLines={1} style={styles.recentRowText}>{suggestion}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {/* نوع النتائج — دائمًا ظاهر */}
      <View style={styles.chipRow}>
        {types.map((entry) => (
          <Chip
            key={entry.value}
            label={entry.label}
            selected={type === entry.value}
            filled
            onPress={() => {
              if (type === entry.value) return;
              const nextCondition = entry.value === 'ads' ? condition : '';
              setType(entry.value);
              setCategoryId('');
              setCondition(nextCondition);
              // بحث سابق أو نص/معيار: أعد البحث بالنوع الجديد صراحة (لا حالة قديمة)؛ وإلا اختر النوع فقط.
              const hasOtherInput = Boolean(query.trim() || city.trim() || minPrice.trim() || maxPrice.trim());
              if (hasSearched || hasOtherInput) {
                if (entry.value === 'all' && !hasOtherInput) {
                  setSubmittedFilters(null);
                  setHasSearched(false);
                  setValidationError('');
                } else {
                  void runSearch({ type: entry.value, categoryId: '', condition: nextCondition });
                }
              }
            }}
          />
        ))}
      </View>

      {/* زر الفلاتر المتقدمة */}
      <View style={styles.actionsRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showAdvanced }}
          onPress={() => setShowAdvanced((v) => !v)}
          style={({ pressed }) => [styles.advancedToggle, pressed && styles.pressed]}
        >
          <Text style={styles.advancedToggleText}>
            {showAdvanced ? 'إخفاء الفلاتر' : 'فلاتر متقدمة'}
            {activeFilterCount > 0 && !showAdvanced ? ` (${activeFilterCount})` : ''}
          </Text>
        </Pressable>
        {hasSearched || activeFilterCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={clearFilters}
            style={({ pressed }) => [styles.clearLink, pressed && styles.pressed]}
          >
            <Text style={styles.clearLinkText}>مسح الكل</Text>
          </Pressable>
        ) : null}
      </View>

      {submittedFilters && !showAdvanced ? (
        <SortBar value={submittedFilters.sort} onChange={(value) => {
          if (value === submittedFilters.sort) return;
          setSort(value);
          runSearch({ ...submittedFilters, sort: value });
        }} />
      ) : null}

      {submittedFilters && !showAdvanced ? (
        <ActiveFilterTags
          tags={activeFilterTags(
            submittedFilters,
            selectedCategory?.nameAr || selectedCategory?.name,
          )}
          onRemove={removeFilterTag}
        />
      ) : null}

      {showAdvanced ? (
        <View style={styles.advancedPanel}>
          {type === 'ads' ? (
            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>حالة الإعلان</Text>
              <View style={styles.chipRow}>
                {conditions.map((entry) => (
                  <Chip
                    key={entry.value || 'all'}
                    label={entry.label}
                    selected={condition === entry.value}
                    onPress={() => setCondition(entry.value)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>المدينة</Text>
            <TextInput
              allowFontScaling
              maxFontSizeMultiplier={1.3}
              accessibilityLabel="المدينة للبحث"
              value={city}
              onChangeText={setCity}
              placeholder="المدينة (اختياري)"
              placeholderTextColor={colors.muted}
              style={styles.input}
              textAlign="right"
            />
          </View>

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>نطاق السعر</Text>
            <View style={styles.priceRow}>
              <TextInput
                allowFontScaling
                maxFontSizeMultiplier={1.3}
                accessibilityLabel="أقل سعر"
                value={minPrice}
                onChangeText={setMinPrice}
                onBlur={() => setMinPrice((v) => normalizeNumericInput(v))}
                keyboardType="decimal-pad"
                placeholder="من"
                placeholderTextColor={colors.muted}
                style={[styles.input, styles.priceInput]}
                textAlign="right"
              />
              <TextInput
                allowFontScaling
                maxFontSizeMultiplier={1.3}
                accessibilityLabel="أعلى سعر"
                value={maxPrice}
                onChangeText={setMaxPrice}
                onBlur={() => setMaxPrice((v) => normalizeNumericInput(v))}
                keyboardType="decimal-pad"
                placeholder="إلى"
                placeholderTextColor={colors.muted}
                style={[styles.input, styles.priceInput]}
                textAlign="right"
              />
            </View>
          </View>

          {type === 'ads' || type === 'products' || type === 'services' ? (
            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>تصنيفات {type === 'ads' ? 'الإعلانات' : type === 'products' ? 'المنتجات' : 'الخدمات'}</Text>
              {categoriesLoading ? <Text style={styles.resultDesc}>جارٍ تحميل التصنيفات…</Text> : null}
              {categoriesError ? (
                <View style={styles.categoryError}>
                  <Text style={styles.resultDesc}>{categoriesError}</Text>
                  <Pressable accessibilityRole="button" onPress={() => setCategoryRetry((value) => value + 1)}>
                    <Text style={styles.categoryRetry}>إعادة تحميل التصنيفات</Text>
                  </Pressable>
                </View>
              ) : categories.length > 0 ? (
                <View style={styles.chipRow}>
                  <Chip label="الكل" selected={!categoryId} onPress={() => setCategoryId('')} />
                  {categories.slice(0, 12).map((cat) => (
                    <Chip
                      key={cat.id}
                      label={cat.nameAr || cat.name}
                      selected={categoryId === cat.id}
                      onPress={() => setCategoryId(cat.id)}
                    />
                  ))}
                </View>
              ) : !categoriesLoading ? (
                <Text style={styles.resultDesc}>لا توجد تصنيفات متاحة لهذا النوع حاليًا.</Text>
              ) : null}
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => void runSearch()}
            style={({ pressed }) => [styles.applyBtn, pressed && styles.pressed]}
          >
            <Text style={styles.applyBtnText}>تطبيق والبحث</Text>
          </Pressable>
        </View>
      ) : null}

      {hasSearched && submittedFilters && (submittedFilters.type === 'ads' || submittedFilters.type === 'products' || submittedFilters.type === 'services') ? (
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            pushOnce({
              pathname: '/saved-searches',
              params: {
                // The saved search is the one that produced the results on screen, not the live form state.
                type: submittedFilters.type,
                q: submittedFilters.query,
                city: submittedFilters.type === 'ads' ? submittedFilters.city : '',
                minPrice: normalizeNumericInput(submittedFilters.minPrice),
                maxPrice: normalizeNumericInput(submittedFilters.maxPrice),
                condition: submittedFilters.type === 'ads' ? submittedFilters.condition : '',
                categoryId: submittedFilters.categoryId,
                label: submittedFilters.query.trim() ? `بحث عن ${submittedFilters.query.trim()}` : 'بحث محفوظ',
              },
            })
          }
          style={({ pressed }) => [styles.saveSearchBtn, pressed && styles.pressed]}
        >
          <Text style={styles.saveSearchText}>حفظ هذا البحث</Text>
        </Pressable>
      ) : null}

      {loading ? <LoadingState message="جارٍ البحث عن النتائج…" /> : null}
      {error ? (
        <ErrorState
          title={validationError ? 'تحقق من البيانات' : 'تعذر إكمال البحث'}
          description={error}
          actionLabel={validationError ? 'تعديل البيانات' : 'إعادة المحاولة'}
          onAction={() => {
            if (validationError) {
              if (validationError.includes('السعر')) setShowAdvanced(true);
              setValidationError('');
              return;
            }
            void searchList.retry();
          }}
        />
      ) : null}
      {items.length > 0 ? (
        <SectionHeader title="نتائج البحث" subtitle={`${resultCountLabel(total)} · الصفحة ${page} من ${totalPages}`} />
      ) : null}
    </View>
  );

  const listEmpty =
    !loading && !error && hasSearched ? (
      <EmptyState
        title="لا توجد نتائج مطابقة"
        description="جرّب تغيير عبارة البحث أو إزالة بعض الفلاتر للحصول على نتائج أكثر."
        actionLabel="مسح الفلاتر والنتائج"
        onAction={clearFilters}
      />
    ) : !loading && !error && !hasSearched ? (
      <View style={{ gap: spacing.lg }}>
        {suggestions.length === 0 ? <CategoryBrowseGrid
          categories={browseCategories}
          onSelect={(category) => {
            setType('ads');
            setCategoryId(category.id);
            setCondition('');
            void runSearch({ type: 'ads', categoryId: category.id, condition: '' });
          }}
        /> : null}
        {recentSearches.length > 0 && suggestions.length === 0 ? (
          <View style={styles.recentBlock}>
            <SectionHeader title="عمليات البحث الأخيرة" actionLabel="مسح السجل" onAction={() => {
              void clearRecentSearches().then(() => setRecentSearches([]));
            }} />
            {recentSearches.map((entry) => {
              const f = entry.filters;
              const parts: string[] = [];
              if (f.query.trim()) parts.push(f.query.trim());
              const typeEntry = types.find((candidate) => candidate.value === f.type);
              if (typeEntry && f.type !== 'all') parts.push(typeEntry.label);
              if (f.city.trim()) parts.push(f.city.trim());
              const label = parts.join(' · ') || 'بحث عام';
              return (
                <Pressable
                  key={`${entry.searchedAt}-${label}`}
                  accessibilityRole="button"
                  accessibilityLabel={`إعادة البحث: ${label}`}
                  onPress={() => applyRecentSearch(f)}
                  style={({ pressed }) => [styles.recentRow, pressed && styles.pressed]}
                >
                  <AppIcon name="time" size={18} color={colors.muted} />
                  <Text numberOfLines={1} style={styles.recentRowText}>{label}</Text>
                  <AppIcon name="forward" size={18} color={colors.muted} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {suggestions.length === 0 && browseCategories.length === 0 && recentSearches.length === 0 ? (
          <EmptyState title="ابدأ البحث في السوق" description="أدخل كلمة أو اختر نوع النتيجة، ثم اضغط «بحث»." />
        ) : null}
      </View>
    ) : null;

  const listFooter =
    !loading && searchList.hasNextPage && items.length > 0 ? (
      <View style={{ gap: 8 }}>
      {searchList.loadMoreError ? <View style={{ marginTop: spacing.sm }}><Notice>{searchList.loadMoreError}</Notice></View> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="تحميل المزيد من نتائج البحث"
        accessibilityState={{ disabled: more }}
        disabled={more}
        onPress={() => void searchList.loadMore()}
        style={({ pressed }) => [styles.loadMoreBtn, pressed && styles.pressed]}
      >
        <Text style={styles.loadMoreText}>
          {more
            ? 'جارٍ تحميل المزيد…'
            : searchList.loadMoreError
              ? COPY.retryAction
              : 'تحميل المزيد'}
        </Text>
      </Pressable>
      </View>
    ) : null;

  const openResult = useCallback((item: SearchResult) => pushOnce(routeFor(item)), []);
  const keyExtractor = useCallback((item: SearchResult) => `${item.type}-${item.id}`, []);
  const renderItem = useCallback(
    ({ item }: { item: SearchResult }) => <SearchResultCard item={item} onOpen={openResult} />,
    [openResult],
  );

  return (
    <ScreenFrame>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <AppFlashList
          refreshControl={<BrandRefreshControl refreshing={searchList.refreshing} onRefresh={() => void searchList.refresh()} />}
          data={items}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={listEmpty ?? undefined}
          ListFooterComponent={listFooter ?? undefined}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={ResultSeparator}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        />
      </KeyboardAvoidingView>
    </ScreenFrame>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  flex: { flex: 1 },
  // FlashList: padding فقط (لا gap ولا flexGrow).
  listContent: {
    padding: spacing.lg,
    paddingBottom: insets.listBottom,
  },
  pressed: { opacity: ux.pressedOpacity },
  // عمليات البحث الأخيرة (حالة البحث الفارغة)
  recentBlock: {
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    padding: spacing.md,
    gap: spacing.xs,
    ...elevation.sm,
  },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingVertical: spacing.sm },
  recentRowText: { flex: 1, color: colors.ink, ...typography.body },

  headerBlock: {
    gap: spacing.md,
    marginBottom: spacing.md + spacing.sm,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  backBtn: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.md,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleCol: { flex: 1, gap: spacing.xxs },
  title: {
    textAlign: 'right',
    ...typography.title,
    color: colors.ink,
  },
  subtitle: {
    textAlign: 'right',
    ...typography.caption,
    color: colors.muted,
  },

  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    gap: spacing.sm,
    borderWidth: 1.5,
    borderColor: colors.controlBorder,
    ...elevation.xs,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    color: colors.ink,
    fontSize: fontSizes[15],
    paddingVertical: spacing.sm,
  },
  clearBtn: {
    minWidth: sizes.touchTarget,
    minHeight: sizes.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtn: {
    backgroundColor: colors.brand,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: {
    color: colors.onBrand,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.bold,
  },

  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    minHeight: 44,
    minWidth: 44,
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipSelected: {
    backgroundColor: colors.brandSoft,
    borderColor: colors.brand,
  },
  chipFilled: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  chipText: {
    ...typography.captionStrong,
    color: colors.muted,
  },
  chipTextSelected: {
    color: colors.brandOnSoft,
  },
  chipTextFilled: {
    color: colors.onBrand,
  },

  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  advancedToggle: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.brandSoft,
  },
  advancedToggleText: {
    color: colors.brandOnSoft,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.semibold,
  },
  clearLink: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  clearLinkText: {
    color: colors.muted,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.semibold,
  },

  advancedPanel: {
    gap: spacing.md,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...elevation.sm,
  },
  fieldGroup: { gap: spacing.sm },
  categoryError: { gap: spacing.xs },
  categoryRetry: { color: colors.brand, ...typography.captionStrong, textAlign: 'right' },
  fieldLabel: {
    ...typography.label,
    color: colors.ink,
    textAlign: 'right',
  },
  input: {
    minHeight: 48,
    borderWidth: 1.5,
    borderColor: colors.controlBorder,
    borderRadius: radius.input ?? radius.md,
    backgroundColor: colors.canvas,
    paddingHorizontal: spacing.md,
    color: colors.ink,
    fontSize: fontSizes[14],
  },
  priceRow: { flexDirection: 'row', gap: spacing.sm },
  priceInput: { flex: 1, minWidth: 0 },

  applyBtn: {
    minHeight: 48,
    borderRadius: radius.button ?? radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: colors.onBrand,
    ...typography.button,
  },

  saveSearchBtn: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.brand,
    backgroundColor: colors.surface,
  },
  saveSearchText: {
    color: colors.brand,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes[13],
  },

  resultDesc: {
    color: colors.muted,
    textAlign: 'right',
    ...typography.caption,
    width: '100%',
  },
  loadMoreBtn: {
    marginTop: spacing.md,
    minHeight: 48,
    borderRadius: radius.md,
    backgroundColor: colors.brandSoft,
    borderWidth: 1,
    borderColor: colors.brandSoftActive ?? colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadMoreText: {
    color: colors.brandOnSoft,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes[14],
  },
});
