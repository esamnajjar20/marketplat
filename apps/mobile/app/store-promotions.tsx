import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';

import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus } from '@/features/auth/AuthContext';
import { fetchMyProducts, type ProductSummary } from '@/features/commerce/commerce.api';
import { cancelPromotion, createPromotion, fetchMyPromotions, type StorePromotion } from '@/features/commerce/store-management.api';
import { EmptyState, Field, Notice, Badge, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { statusLabel } from '@/lib/status-labels';
import { formatSafeDate } from '@/lib/date-format';
import { showToast } from '@/lib/toast';
import { fontWeights, radius, spacing } from '@/theme/tokens';
const futureDate = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const datePresets = [{
    days: 7, label: '7 أيام'
  }, {
    days: 14, label: '14 يومًا'
  }, {
    days: 30, label: '30 يومًا'
  }] as const;
const promoStatusTone = (status: string): 'success' | 'danger' | 'muted' => (status === 'ACTIVE' ? 'success' : status === 'CANCELLED' ? 'danger' : 'muted');
export default function StorePromotionsScreen() {
  const { colors } = useAppTheme();
  const routeParams = useLocalSearchParams<{ storeId?: string | string[] }>();
  const storeId = Array.isArray(routeParams.storeId) ? routeParams.storeId[0] : routeParams.storeId;
  const { csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const [items, setItems] = useState<StorePromotion[]>([]);
  const [promotionsPage, setPromotionsPage] = useState(1);
  const [promotionsTotalPages, setPromotionsTotalPages] = useState(1);
  const [loadingMorePromotions, setLoadingMorePromotions] = useState(false);
  const hasLoadedRef = useRef(false);
  const [products, setProducts] = useState<ProductSummary[]>([]);
  const [productsPage, setProductsPage] = useState(1);
  const [productsTotalPages, setProductsTotalPages] = useState(1);
  const [loadingMoreProducts, setLoadingMoreProducts] = useState(false);
  const [productId, setProductId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<'PERCENTAGE' | 'FIXED_AMOUNT'>('PERCENTAGE');
  const [value, setValue] = useState('10');
  const [startsAt, setStartsAt] = useState(() => new Date(Date.now() + 60000).toISOString());
  const [endsAt, setEndsAt] = useState(futureDate(7));
  const [maxUses, setMaxUses] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorRetryable, setErrorRetryable] = useState(false);
  const [staleNotice, setStaleNotice] = useState('');
  const [cancellingId, setCancellingId] = useState('');
  const cancellingRef = useRef(false);
  const submittingRef = useRef(false);
  // quiet=true is used right after a successful write: a failed reload must not read as a failed write, so it only reports false.
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    if (isRestoring)
      return false;
    const token = getAccessToken();
    if (!token) {
      setLoading(false);
      return false;
    }
    if (!hasLoadedRef.current)
      setLoading(true);
    if (!quiet) { setError(''); setStaleNotice(''); }
    try {
      const [aR, pR] = await Promise.allSettled([fetchMyPromotions(token, storeId), fetchMyProducts(token, '', { storeId })]);
      if (aR.status === 'rejected')
        throw aR.reason;
      setItems(aR.value.items);
      setPromotionsPage(aR.value.page);
      setPromotionsTotalPages(aR.value.totalPages);
      if (pR.status === 'fulfilled') {
        setProducts(pR.value.items);
        setProductsPage(pR.value.page);
        setProductsTotalPages(pR.value.totalPages);
        setProductId(v => v || pR.value.items[0]?.id || '');
      }
      else if (!quiet) {
        setProducts([]);
        setProductId('');
        setError('تعذر تحميل قائمة المنتجات لإنشاء عرض جديد.'); setErrorRetryable(true);
      }
      return true;
    }
    catch (e) {
      if (!quiet) { setError(e instanceof Error ? e.message : 'تعذر تحميل العروض.'); setErrorRetryable(true); }
      return false;
    }
    finally {
      hasLoadedRef.current = true;
      setLoading(false);
    }
  }, [getAccessToken, isRestoring, storeId]);
  useEffect(() => {
    void load();
  }, [load]);
  const loadMorePromotions = async () => {
    const token = getAccessToken();
    if (!token || loadingMorePromotions || promotionsPage >= promotionsTotalPages) return;
    setLoadingMorePromotions(true);
    setError('');
    setErrorRetryable(false);
    try {
      const next = await fetchMyPromotions(token, storeId, promotionsPage + 1);
      setItems(current => {
        const ids = new Set(current.map(item => item.id));
        return [...current, ...next.items.filter(item => !ids.has(item.id))];
      });
      setPromotionsPage(next.page);
      setPromotionsTotalPages(next.totalPages);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل المزيد من العروض.');
    } finally {
      setLoadingMorePromotions(false);
    }
  };
  const loadMoreProducts = async () => {
    const token = getAccessToken();
    if (!token || loadingMoreProducts || productsPage >= productsTotalPages)
      return;
    setLoadingMoreProducts(true);
    setError('');
    try {
      const next = await fetchMyProducts(token, '', {
        page: productsPage + 1, limit: 50, storeId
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
  const cancelPromo = async (item: StorePromotion) => {
    if (cancellingRef.current) return;
    const token = getAccessToken();
    if (!token) { pushOnce('/login'); return; }
    cancellingRef.current = true;
    setCancellingId(item.id);
    setError('');
    setStaleNotice('');
    try {
      await cancelPromotion(item.id, token, csrfToken);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إلغاء العرض.'); setErrorRetryable(false);
      cancellingRef.current = false;
      setCancellingId('');
      return;
    }
    setItems(current => current.map(promo => promo.id === item.id ? { ...promo, status: 'CANCELLED' } : promo));
    showToast('تم إلغاء العرض', 'تم إلغاء العرض.', 'success');
    if (!(await load(true))) setStaleNotice('تم إلغاء العرض، لكن تعذر تحديث القائمة. قد لا تظهر أحدث الحالات.');
    cancellingRef.current = false;
    setCancellingId('');
  };
  const submit = async () => {
    const token = getAccessToken();
    if (!token)
      return pushOnce('/login');
    const n = Number(normalizeNumericInput(value));
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    const max = maxUses.trim() ? Number(normalizeNumericInput(maxUses)) : undefined;
    if (!productId || title.trim().length < 2 || !Number.isFinite(n) || n <= 0 || (type === 'PERCENTAGE' && n > 100) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || (max !== undefined && (!Number.isInteger(max) || max < 1))) {
      setError('تحقق من المنتج والعنوان وقيمة الخصم والتواريخ والحد الأقصى للاستخدام.'); setErrorRetryable(false);
      return;
    }
    if (start.getTime() <= Date.now()) {
      const bumped = new Date(Date.now() + 60000).toISOString();
      setStartsAt(bumped);
      setError('وقت البداية مضى أثناء ملء النموذج؛ حُدّث تلقائيًا إلى الآن + دقيقة. اضغط "إنشاء العرض" مجددًا.'); setErrorRetryable(false);
      return;
    }
    // قفل متزامن: نقرتان في نفس الـtick كانتا ترسلان طلبين قبل أن يُعاد الرسم بـ busy.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const created = await createPromotion({
        productId, title: title.trim(), description: description.trim() || undefined, discountType: type, discountValue: n, startsAt: start.toISOString(), endsAt: end.toISOString(), ...(max ? { maxUses: max } : {})
      }, token, csrfToken, storeId);
      setTitle('');
      setDescription('');
      showToast('تم إنشاء العرض', 'تم إرسال العرض إلى الخادم.', 'success');
      if (!(await load(true))) {
        if (created?.id) setItems(current => current.some(item => item.id === created.id) ? current : [{ ...created, product: created.product ?? products.find(p => p.id === created.productId) }, ...current]);
        setStaleNotice('تم إنشاء العرض، لكن تعذر تحديث القائمة. قد لا تظهر أحدث الحالات.');
      }
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إنشاء العرض.'); setErrorRetryable(false);
    }
    finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };
  return <PageShell title="العروض الترويجية">{isRestoring ? <Notice tone="muted">جارٍ استعادة الجلسة…</Notice> : !getAccessToken() ? <><Notice>سجّل الدخول لإدارة عروض متجرك.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')}/></> : loading ? <Notice tone="muted">جارٍ تحميل العروض والمنتجات…</Notice> : <><SectionCard><Text tone="ink" strong size={17}>إنشاء عرض</Text><Text tone="ink" strong>اختر المنتج</Text><View style={{ gap: spacing.sm }}>{products.map(p => <Pressable accessibilityRole="radio" accessibilityState={{ selected: productId === p.id }} key={p.id} onPress={() => setProductId(p.id)} style={{
    minHeight: 44, justifyContent: 'center', padding: spacing.md, borderRadius: radius.sm, borderWidth: 1, borderColor: productId === p.id ? colors.brand : colors.border, backgroundColor: productId === p.id ? colors.brandSoft : colors.surface
  }}><Text tone="ink" style={productId === p.id ? { color: colors.brandOnSoft } : undefined}>{p.name} · {formatMoney(p.price)}</Text></Pressable>)}</View>{productsPage < productsTotalPages ? <PrimaryButton label={loadingMoreProducts ? 'جارٍ تحميل المنتجات…' : 'تحميل المزيد من المنتجات'} variant="secondary" busy={loadingMoreProducts} onPress={() => void loadMoreProducts()}/> : null}<Field label="عنوان العرض" value={title} onChangeText={setTitle} maxLength={200} placeholder="عنوان العرض"/><Field label="الوصف (اختياري)" value={description} onChangeText={setDescription} maxLength={500} multiline placeholder="تفاصيل العرض"/><View style={{
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
  }}>{([['PERCENTAGE', 'خصم نسبة %'], ['FIXED_AMOUNT', 'خصم مبلغ (شيكل)']] as const).map(([v, l]) => <Pressable accessibilityRole="radio" accessibilityState={{ selected: type === v }} key={v} onPress={() => setType(v)} style={{
    flexGrow: 1, flexBasis: '44%', minWidth: 108, minHeight: 44, justifyContent: 'center', padding: spacing.md, borderRadius: radius.sm, backgroundColor: type === v ? colors.brandSoft : colors.surface, borderWidth: 1, borderColor: type === v ? colors.brand : colors.border
  }}><Text style={{
    textAlign: 'center', color: type === v ? colors.brandOnSoft : colors.ink, fontWeight: fontWeights.bold
  }}>{l}</Text></Pressable>)}</View><Field label="قيمة الخصم" value={value} onChangeText={setValue} keyboardType="numeric" placeholder="10"/><Text tone="ink" strong>بداية العرض: {formatSafeDate(startsAt, 'dateTime')}</Text><View style={{
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
  }}>{[{
      hours: 0, label: 'بعد دقيقة', minutes: 1
    }, {
      hours: 1, label: 'بعد ساعة', minutes: 0
    }].map(p => <Pressable key={p.label} accessibilityRole="button" onPress={() => setStartsAt(new Date(Date.now() + (p.hours * 3600000) + (p.minutes * 60000)).toISOString())} style={{
    flexGrow: 1, minWidth: 78, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, backgroundColor: colors.surface
  }}><Text style={{
    color: colors.brand, fontWeight: fontWeights.bold
  }}>ابدأ {p.label}</Text></Pressable>)}</View><Text tone="ink" strong>نهاية العرض: {formatSafeDate(endsAt, 'dateTime')}</Text><View style={{
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
  }}>{datePresets.map(p => <Pressable key={p.days} accessibilityRole="button" onPress={() => setEndsAt(futureDate(p.days))} style={{
    flexGrow: 1, minWidth: 78, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, backgroundColor: colors.surface
  }}><Text style={{
    color: colors.brand, fontWeight: fontWeights.bold
  }}>بعد {p.label}</Text></Pressable>)}</View><Field label="حد الاستخدام (اختياري)" value={maxUses} onChangeText={setMaxUses} keyboardType="numeric" placeholder="اتركه فارغًا دون حد"/><PrimaryButton label="إنشاء العرض" onPress={() => void submit()} busy={busy}/></SectionCard>{staleNotice ? <><Notice tone="warning">{staleNotice}</Notice><PrimaryButton label="تحديث القائمة" variant="secondary" onPress={() => void load()}/></> : null}{error ? <><Notice>{error}</Notice>{errorRetryable ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void load()}/> : null}</> : null}{!loading && !error && items.length === 0 ? <EmptyState title="لا توجد عروض ترويجية بعد" description="أنشئ أول عرض من النموذج أعلاه." /> : null}{items.map(item => <SectionCard key={item.id}><Text tone="ink" strong size={15}>{item.title}</Text><Text tone="muted" size={12}>المنتج: {item.product?.name || 'غير محدد'}</Text><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={item.discountType === 'PERCENTAGE' ? `${item.discountValue}% خصم` : `${formatMoney(item.discountValue)} خصم`} tone="brand" /><Badge label={statusLabel(item.status)} tone={promoStatusTone(item.status)} /><Badge label={`الاستخدامات ${item.usageCount}${item.maxUses ? ` / ${item.maxUses}` : ''}`} tone="muted" /></View><Text tone="muted">من {formatSafeDate(item.startsAt, 'dateTime')} إلى {formatSafeDate(item.endsAt, 'dateTime')}</Text>{!['CANCELLED', 'EXPIRED'].includes(item.status) ? <PrimaryButton label="إلغاء العرض" variant="danger" busy={cancellingId === item.id} disabled={Boolean(cancellingId)} onPress={() => confirmAlert('إلغاء العرض', 'هل تريد إلغاء هذا العرض؟', [{
      text: 'رجوع', style: 'cancel'
    }, {
      text: 'إلغاء العرض', style: 'destructive', onPress: () => { void cancelPromo(item); }
    }])}/> : null}</SectionCard>)}{promotionsPage < promotionsTotalPages ? <PrimaryButton label={loadingMorePromotions ? 'جارٍ تحميل العروض…' : 'تحميل المزيد من العروض'} variant="secondary" busy={loadingMorePromotions} disabled={loadingMorePromotions} onPress={() => void loadMorePromotions()}/> : null}</>}</PageShell>;
}
