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
  // مفتاح العملية الجارية (واحدة في كل مرة) + قفل متزامن يمنع الضغط المزدوج قبل إعادة الرسم.
  const [busyKey, setBusyKey] = useState('');
  const busyRef = useRef(false);
  const busy = busyKey !== '';
  const loadSeqRef = useRef(0);
  const serverNamesRef = useRef<Record<string, string>>({});
  const [error, setError] = useState('');
  const [errorRetryable, setErrorRetryable] = useState(false);
  const hasLoadedRef = useRef(false);
  const load = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    if (!hasLoadedRef.current)
      setLoading(true);
    setError('');
    try {
      const [csR, psR, stR] = await Promise.allSettled([fetchMyCollections(accessToken, storeIdParam), fetchMyProducts(accessToken, '', { storeId: storeIdParam }), storeIdParam ? fetchStore(storeIdParam) : fetchMyStore(accessToken)]);
      if (seq !== loadSeqRef.current)
        return;
      if (csR.status === 'rejected')
        throw csR.reason;
      setItems(csR.value);
      // لا نمحو ما كتبه المستخدم في حقل مجموعة أخرى: نحتفظ بالتعديل غير المحفوظ (يختلف عن آخر اسم من الخادم).
      const prevServer = serverNamesRef.current;
      const nextServer = Object.fromEntries(csR.value.map(c => [c.id, c.name]));
      serverNamesRef.current = nextServer;
      setEditNames(old => Object.fromEntries(csR.value.map(c => [c.id, old[c.id] !== undefined && old[c.id] !== prevServer[c.id] ? old[c.id] : c.name])));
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
      if (seq !== loadSeqRef.current)
        return;
      setError(e instanceof Error ? e.message : 'تعذر تحميل المجموعات.'); setErrorRetryable(true);
    }
    finally {
      if (seq === loadSeqRef.current) {
        hasLoadedRef.current = true;
        setLoading(false);
      }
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
    if (busyRef.current)
      return;
    busyRef.current = true;
    setBusyKey('create');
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
      busyRef.current = false;
      setBusyKey('');
    }
  };
  const fetchRows = async (collectionId: string) => {
    const rows = await fetchManagedCollectionProducts(collectionId, accessToken!);
    setCollectionProducts(v => ({
      ...v, [collectionId]: rows
    }));
  };
  // key: يحدد الزر الذي يظهر عليه busy. refreshCollectionId: مجموعة مفتوحة تُعاد قائمة منتجاتها بعد النجاح.
  const runItem = async (key: string, fn: () => Promise<unknown>, refreshCollectionId?: string) => {
    if (!accessToken || busyRef.current)
      return;
    busyRef.current = true;
    setBusyKey(key);
    setError('');
    try {
      await fn();
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تنفيذ العملية.'); setErrorRetryable(false);
      busyRef.current = false;
      setBusyKey('');
      return;
    }
    try {
      await load();
      if (refreshCollectionId)
        await fetchRows(refreshCollectionId);
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تم تنفيذ العملية لكن تعذر تحديث القائمة.'); setErrorRetryable(true);
    }
    finally {
      busyRef.current = false;
      setBusyKey('');
    }
  };
  const toggleProducts = async (collectionId: string) => {
    if (expandedCollections[collectionId]) {
      setExpandedCollections(v => ({
        ...v, [collectionId]: false
      }));
      return;
    }
    if (collectionLoading)
      return;
    setCollectionLoading(collectionId);
    setError('');
    try {
      if (!collectionId) throw new Error('معرّف المجموعة مفقود.');
      await fetchRows(collectionId);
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
  return <PageShell title="مجموعات منتجات المتجر">{!accessToken ? <><Notice>سجّل الدخول لإدارة مجموعات المتجر.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => router.push('/login')}/></> : loading ? <Notice tone="muted">جارٍ تحميل المجموعات والمنتجات…</Notice> : <><SectionCard><Text tone="ink" strong size={17}>إنشاء مجموعة</Text><Field label="اسم المجموعة" value={name} onChangeText={setName} maxLength={100} placeholder="مثال: العروض المميزة"/><Field label="وصف اختياري" value={description} onChangeText={setDescription} multiline maxLength={500} placeholder="وصف قصير للمجموعة"/><PrimaryButton label="إنشاء المجموعة" onPress={() => void create()} busy={busyKey === 'create'} disabled={busy}/></SectionCard>{error ? <><Notice>{error}</Notice>{errorRetryable ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void load()}/> : null}</> : null}{productsPage < productsTotalPages ? <PrimaryButton label={loadingMoreProducts ? 'جارٍ تحميل المنتجات…' : 'تحميل المزيد من المنتجات المتاحة للإضافة'} variant="secondary" busy={loadingMoreProducts} onPress={() => void loadMoreProducts()}/> : null}{items.length === 0 ? <Notice tone="muted">لم تنشئ مجموعات بعد.</Notice> : items.map(item => <SectionCard key={item.id}><Text tone="ink" strong size={16}>{item.name}</Text><Text tone="muted">{item.description || 'بدون وصف'}</Text><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={`${item._count?.products ?? 0} منتج`} tone="muted" /><Badge label={item.isActive ? 'ظاهرة للزوار' : 'مخفية'} tone={item.isActive ? 'success' : 'muted'} /></View><Field label="تعديل اسم المجموعة" value={editNames[item.id] ?? item.name} onChangeText={v => setEditNames(old => ({
    ...old, [item.id]: v
  }))} maxLength={100} placeholder="اسم المجموعة"/><PrimaryButton label="حفظ الاسم" variant="secondary" busy={busyKey === `save:${item.id}`} disabled={busy || (editNames[item.id] ?? item.name).trim().length < 2 || (editNames[item.id] ?? item.name).trim() === item.name} onPress={() => void runItem(`save:${item.id}`, () => updateCollection(item.id, { name: (editNames[item.id] ?? item.name).trim() }, accessToken, csrfToken))}/><View style={{
    flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap'
  }}><PrimaryButton label={item.isActive ? 'إخفاء المجموعة' : 'إظهار المجموعة'} variant="secondary" busy={busyKey === `vis:${item.id}`} disabled={busy} onPress={() => void runItem(`vis:${item.id}`, () => updateCollection(item.id, { isActive: !item.isActive }, accessToken, csrfToken))}/><PrimaryButton label="حذف" variant="danger" busy={busyKey === `del:${item.id}`} disabled={busy} onPress={() => confirmAlert('حذف المجموعة', 'سيؤدي الحذف إلى إزالة المجموعة من واجهة المتجر. هل تريد المتابعة؟', [{
      text: 'إلغاء', style: 'cancel'
    }, {
      text: 'حذف', style: 'destructive', onPress: () => void runItem(`del:${item.id}`, () => deleteCollection(item.id, accessToken, csrfToken))
    }])}/></View><PrimaryButton label={expandedCollections[item.id] ? 'إخفاء المنتجات الموجودة' : 'إدارة المنتجات الموجودة'} variant="secondary" busy={collectionLoading === item.id} disabled={Boolean(collectionLoading) || busy} onPress={() => void toggleProducts(item.id)}/>{expandedCollections[item.id] && collectionProducts[item.id]?.length ? <><Text tone="ink" strong>المنتجات داخل المجموعة</Text>{collectionProducts[item.id].map(p => <View key={p.id} style={{
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm
  }}><Text style={{
    flex: 1, textAlign: 'right', color: colors.ink
  }}>{p.name}</Text><Pressable accessibilityRole="button" disabled={busy} onPress={() => void runItem(`rm:${item.id}:${p.id}`, () => removeProductFromCollection(item.id, p.id, accessToken, csrfToken), item.id)} style={{
    padding: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, opacity: busy ? 0.5 : 1
  }}><Text style={{
    color: colors.danger, fontWeight: fontWeights.bold
  }}>{busyKey === `rm:${item.id}:${p.id}` ? 'جارٍ الإزالة…' : 'إزالة'}</Text></Pressable></View>)}</> : expandedCollections[item.id] ? <Text tone="muted">لا توجد منتجات في هذه المجموعة أو لا يمكن عرضها حاليًا.</Text> : null}{products.length > 0 ? <><Text tone="ink" strong>إضافة منتج إلى هذه المجموعة</Text><View style={{
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
  }}>{products.map(p => <Pressable accessibilityRole="button" key={p.id} onPress={() => setSelectedProduct(v => ({
    ...v, [item.id]: p.id
  }))} style={{
    padding: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: selectedProduct[item.id] === p.id ? colors.brand : colors.border, backgroundColor: selectedProduct[item.id] === p.id ? colors.brandSoft : colors.surface
  }}><Text style={{
    color: colors.ink, fontSize: fontSizes[12]
  }}>{p.name}</Text></Pressable>)}</View><PrimaryButton label="إضافة المنتج المحدد" busy={busyKey === `add:${item.id}`} disabled={busy || !selectedProduct[item.id]} onPress={() => void runItem(`add:${item.id}`, () => addProductToCollection(item.id, selectedProduct[item.id]!, accessToken, csrfToken), expandedCollections[item.id] ? item.id : undefined)}/></> : <Text tone="muted">أضف منتجًا أولًا من صفحة منتجاتي.</Text>}</SectionCard>)}{storeId ? <PrimaryButton label="معاينة صفحة المتجر" variant="secondary" onPress={() => router.push(`/stores/${encodeURIComponent(storeId)}`)}/> : null}</>}</PageShell>;
}
