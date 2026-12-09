import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';
import { router, useLocalSearchParams } from 'expo-router';
import { useAuthSession } from '@/features/auth/AuthContext';
import { fetchMyProducts, fetchMyStore, fetchStore, type ProductSummary } from '@/features/commerce/commerce.api';
import { addProductToCollection, createCollection, deleteCollection, fetchMyCollections, fetchManagedCollectionProducts, removeProductFromCollection, updateCollection, type StoreCollection } from '@/features/commerce/store-management.api';
import { Field, Notice, Badge, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
export default function StoreCollectionsScreen() {
  const { colors } = useAppTheme();
  const routeParams = useLocalSearchParams<{ storeId?: string | string[] }>();
  const storeIdParam = Array.isArray(routeParams.storeId) ? routeParams.storeId[0] : routeParams.storeId;
  const { accessToken, csrfToken } = useAuthSession();
  const [items, setItems] = useState<StoreCollection[]>([]);
  const [products, setProducts] = useState<ProductSummary[]>([]);
  const [productsPage, setProductsPage] = useState(1);
  const [productsTotalPages, setProductsTotalPages] = useState(1);
  const [loadingMoreProducts, setLoadingMoreProducts] = useState(false);
  const [storeId, setStoreId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Record<string, string>>({});
  const [editNames, setEditNames] = useState<Record<string, string>>({});
  const [collectionProducts, setCollectionProducts] = useState<Record<string, ProductSummary[]>>({});
  const [expandedCollections, setExpandedCollections] = useState<Record<string, boolean>>({});
  const [collectionLoading, setCollectionLoading] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorRetryable, setErrorRetryable] = useState(false);
  const hasLoadedRef = useRef(false);
  const load = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    if (!hasLoadedRef.current)
      setLoading(true);
    setError('');
    try {
      const [csR, psR, stR] = await Promise.allSettled([fetchMyCollections(accessToken, storeIdParam), fetchMyProducts(accessToken, '', { storeId: storeIdParam }), storeIdParam ? fetchStore(storeIdParam) : fetchMyStore(accessToken)]);
      if (csR.status === 'rejected')
        throw csR.reason;
      setItems(csR.value);
      setEditNames(Object.fromEntries(csR.value.map(c => [c.id, c.name])));
      if (psR.status === 'fulfilled') {
        setProducts(psR.value.items);
        setProductsPage(psR.value.page);
        setProductsTotalPages(psR.value.totalPages);
      }
      else {
        setProducts([]);
        setError('تعذر تحميل قائمة المنتجات للإضافة.'); setErrorRetryable(true);
      }
      setStoreId(stR.status === 'fulfilled' ? (stR.value?.id || '') : '');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل المجموعات.'); setErrorRetryable(true);
    }
    finally {
      hasLoadedRef.current = true;
      setLoading(false);
    }
  }, [accessToken, storeIdParam]);
  useEffect(() => {
    void load();
  }, [load]);
  const loadMoreProducts = async () => {
    if (!accessToken || loadingMoreProducts || productsPage >= productsTotalPages)
      return;
    setLoadingMoreProducts(true);
    setError('');
    try {
      const next = await fetchMyProducts(accessToken, '', {
        page: productsPage + 1, limit: 50, storeId: storeIdParam
      });
      setProducts(old => {
        const ids = new Set(old.map(p => p.id));
        return [...old, ...next.items.filter(p => !ids.has(p.id))];
      });
      setProductsPage(next.page);
      setProductsTotalPages(next.totalPages);
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل المزيد من المنتجات.'); setErrorRetryable(true);
    }
    finally {
      setLoadingMoreProducts(false);
    }
  };
  const create = async () => {
    if (!accessToken)
      return router.push('/login');
    if (name.trim().length < 2) {
      setError('اسم المجموعة يجب أن يتكون من حرفين على الأقل.'); setErrorRetryable(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createCollection({
        name: name.trim(), description: description.trim() || undefined
      }, accessToken, csrfToken, storeIdParam);
      setName('');
      setDescription('');
      await load();
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إنشاء المجموعة.'); setErrorRetryable(false);
    }
    finally {
      setBusy(false);
    }
  };
  const runItem = async (fn: () => Promise<unknown>) => {
    if (!accessToken)
      return;
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تنفيذ العملية.'); setErrorRetryable(false);
    }
    finally {
      setBusy(false);
    }
  };
  const toggleProducts = async (collectionId: string) => {
    if (expandedCollections[collectionId]) {
      setExpandedCollections(v => ({
        ...v, [collectionId]: false
      }));
      return;
    }
    setCollectionLoading(collectionId);
    setError('');
    try {
      if (!collectionId) throw new Error('Missing collection ID');
      const rows = await fetchManagedCollectionProducts(collectionId!, accessToken!);
      setCollectionProducts(v => ({
        ...v, [collectionId]: rows
      }));
      setExpandedCollections(v => ({
        ...v, [collectionId]: true
      }));
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل منتجات المجموعة للإدارة.'); setErrorRetryable(false);
    }
    finally {
      setCollectionLoading('');
    }
  };
  return <PageShell title="مجموعات منتجات المتجر">{!accessToken ? <><Notice>سجّل الدخول لإدارة مجموعات المتجر.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => router.push('/login')}/></> : loading ? <Notice tone="muted">جارٍ تحميل المجموعات والمنتجات…</Notice> : <><SectionCard><Text tone="ink" strong size={17}>إنشاء مجموعة</Text><Field label="اسم المجموعة" value={name} onChangeText={setName} maxLength={100} placeholder="مثال: العروض المميزة"/><Field label="وصف اختياري" value={description} onChangeText={setDescription} multiline maxLength={500} placeholder="وصف قصير للمجموعة"/><PrimaryButton label="إنشاء المجموعة" onPress={() => void create()} busy={busy}/></SectionCard>{error ? <><Notice>{error}</Notice>{errorRetryable ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void load()}/> : null}</> : null}{productsPage < productsTotalPages ? <PrimaryButton label={loadingMoreProducts ? 'جارٍ تحميل المنتجات…' : 'تحميل المزيد من المنتجات المتاحة للإضافة'} variant="secondary" busy={loadingMoreProducts} onPress={() => void loadMoreProducts()}/> : null}{items.length === 0 ? <Notice tone="muted">لم تنشئ مجموعات بعد.</Notice> : items.map(item => <SectionCard key={item.id}><Text tone="ink" strong size={16}>{item.name}</Text><Text tone="muted">{item.description || 'بدون وصف'}</Text><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={`${item._count?.products ?? 0} منتج`} tone="muted" /><Badge label={item.isActive ? 'ظاهرة للزوار' : 'مخفية'} tone={item.isActive ? 'success' : 'muted'} /></View><Field label="تعديل اسم المجموعة" value={editNames[item.id] ?? item.name} onChangeText={v => setEditNames(old => ({
    ...old, [item.id]: v
  }))} maxLength={100} placeholder="اسم المجموعة"/><PrimaryButton label="حفظ الاسم" variant="secondary" busy={busy} disabled={(editNames[item.id] ?? item.name).trim().length < 2 || (editNames[item.id] ?? item.name).trim() === item.name} onPress={() => void runItem(() => updateCollection(item.id, { name: (editNames[item.id] ?? item.name).trim() }, accessToken, csrfToken))}/><View style={{
    flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap'
  }}><PrimaryButton label={item.isActive ? 'إخفاء المجموعة' : 'إظهار المجموعة'} variant="secondary" busy={busy} onPress={() => void runItem(() => updateCollection(item.id, { isActive: !item.isActive }, accessToken, csrfToken))}/><PrimaryButton label="حذف" variant="danger" onPress={() => confirmAlert('حذف المجموعة', 'سيؤدي الحذف إلى إزالة المجموعة من واجهة المتجر. هل تريد المتابعة؟', [{
      text: 'إلغاء', style: 'cancel'
    }, {
      text: 'حذف', style: 'destructive', onPress: () => void runItem(() => deleteCollection(item.id, accessToken, csrfToken))
    }])}/></View><PrimaryButton label={expandedCollections[item.id] ? 'إخفاء المنتجات الموجودة' : 'إدارة المنتجات الموجودة'} variant="secondary" busy={collectionLoading === item.id} onPress={() => void toggleProducts(item.id)}/>{expandedCollections[item.id] && collectionProducts[item.id]?.length ? <><Text tone="ink" strong>المنتجات داخل المجموعة</Text>{collectionProducts[item.id].map(p => <View key={p.id} style={{
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm
  }}><Text style={{
    flex: 1, textAlign: 'right', color: colors.ink
  }}>{p.name}</Text><Pressable accessibilityRole="button" onPress={() => void runItem(() => removeProductFromCollection(item.id, p.id, accessToken, csrfToken))} style={{
    padding: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border
  }}><Text style={{
    color: colors.danger, fontWeight: fontWeights.bold
  }}>إزالة</Text></Pressable></View>)}</> : expandedCollections[item.id] ? <Text tone="muted">لا توجد منتجات في هذه المجموعة أو لا يمكن عرضها حاليًا.</Text> : null}{products.length > 0 ? <><Text tone="ink" strong>إضافة منتج إلى هذه المجموعة</Text><View style={{
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
  }}>{products.map(p => <Pressable accessibilityRole="button" key={p.id} onPress={() => setSelectedProduct(v => ({
    ...v, [item.id]: p.id
  }))} style={{
    padding: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: selectedProduct[item.id] === p.id ? colors.brand : colors.border, backgroundColor: selectedProduct[item.id] === p.id ? colors.brandSoft : colors.surface
  }}><Text style={{
    color: colors.ink, fontSize: fontSizes[12]
  }}>{p.name}</Text></Pressable>)}</View><PrimaryButton label="إضافة المنتج المحدد" disabled={!selectedProduct[item.id]} onPress={() => void runItem(() => addProductToCollection(item.id, selectedProduct[item.id]!, accessToken, csrfToken))}/></> : <Text tone="muted">أضف منتجًا أولًا من صفحة منتجاتي.</Text>}</SectionCard>)}{storeId ? <PrimaryButton label="معاينة صفحة المتجر" variant="secondary" onPress={() => router.push(`/stores/${encodeURIComponent(storeId)}`)}/> : null}</>}</PageShell>;
}
