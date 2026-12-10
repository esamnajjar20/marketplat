import { secureRandomToken } from '@/lib/operation-id';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { Spinner, Field, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack, pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { AppImage } from '@/components/AppImage';
import type { TextInputHandle } from '@/components/ui/Field';
import { AppText } from '@/components/ui/AppText';
import { fontSizes, radius, spacing, typography, fontWeights, ux } from '@/theme/tokens';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { ApiError } from '@/api/client';
import { fetchProduct, type ProductSummary } from '@/features/commerce/commerce.api';
import { createMarketplaceOrder } from '@/features/commerce/orders.api';
import { enqueueMarketplaceOrder } from '@/storage/outbox-manager';
import { formatMoney } from '@/lib/formatters';
import { getProductPricing } from '@/features/commerce/product-pricing';
import { domainLabel } from '@/lib/status-labels';

const money = (value: unknown) => formatMoney(value);
function makeKey() { return `mob-order-${Date.now()}-${secureRandomToken(8)}`; }
// Accept Latin, Arabic-Indic and Persian digits, spaces, dashes and one leading "+"; return null when invalid.
function normalizePhone(input: string): string | null {
  const latin = input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .trim();
  if (!/^\+?[0-9][0-9\s-]*$/.test(latin)) return null;
  const digits = latin.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return `${latin.startsWith('+') ? '+' : ''}${digits}`;
}

export default function OrderCheckoutScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ productId?: string | string[] }>();
  const productId = Array.isArray(params.productId) ? params.productId[0] : params.productId;
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [product, setProduct] = useState<ProductSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [recipientName, setRecipientName] = useState(user?.name ?? '');
  const nameSeededRef = useRef(Boolean(user?.name));
  const [recipientPhone, setRecipientPhone] = useState('');
  const [shippingCity, setShippingCity] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [buyerNote, setBuyerNote] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(makeKey);
  const submittingRef = useRef(false);
  const keyedPayloadRef = useRef<string | null>(null);
  const nameRef = useRef<TextInputHandle>(null);
  const phoneRef = useRef<TextInputHandle>(null);
  const cityRef = useRef<TextInputHandle>(null);
  const addressRef = useRef<TextInputHandle>(null);
  const noteRef = useRef<TextInputHandle>(null);

  const load = useCallback(async () => {
    if (!productId) { setLoading(false); setError('معرّف المنتج غير صالح.'); return; }
    setLoading(true);
    setError('');
    try { setProduct(await fetchProduct(productId)); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذر تحميل المنتج.'); }
    finally { setLoading(false); }
  }, [productId]);

  useEffect(() => { void load(); }, [load]);
  // Prefill the recipient once when the user first becomes known; never refill after the user clears it.
  useEffect(() => {
    if (!user?.name || nameSeededRef.current) return;
    nameSeededRef.current = true;
    setRecipientName((current) => current || user.name);
  }, [user?.name]);

  const rawUnitPrice = product ? getProductPricing(product).currentPrice : null;
  const unitPrice = Number(rawUnitPrice);
  const validPrice = rawUnitPrice !== undefined && rawUnitPrice !== null && rawUnitPrice !== '' && Number.isFinite(unitPrice) && unitPrice >= 0;
  const maxQuantity = Math.max(1, Math.min(product?.stockQuantity ?? 100, 100));
  const outOfStock = product?.availability === 'OUT_OF_STOCK' || (product?.stockQuantity != null && product.stockQuantity <= 0);
  const total = useMemo(() => unitPrice * quantity, [unitPrice, quantity]);

  const submit = async () => {
    if (submittingRef.current) return;
    if (!user || !accessToken) {
      // أعد الضيف إلى شاشة إتمام الطلب بعد تسجيل الدخول حتى لا يضيع ما جهّزه.
      const back = productId ? `/order-checkout?productId=${encodeURIComponent(productId)}` : '/order-checkout';
      pushOnce(toAppHref(`/login?redirect=${encodeURIComponent(back)}`));
      return;
    }
    if (!product || !product.store?.id) { setError('لا يمكن تحديد المتجر المسؤول عن هذا المنتج.'); return; }
    if (outOfStock || (product.stockQuantity != null && quantity > product.stockQuantity)) { setError('الكمية المطلوبة غير متوفرة.'); return; }
    if (!validPrice) { setError('سعر المنتج غير صالح حاليًا. حدّث الصفحة أو تواصل مع المتجر.'); return; }
    if (recipientName.trim().length < 2 || recipientPhone.trim().length < 6 || shippingCity.trim().length < 2 || shippingAddress.trim().length < 4) {
      setError('أكمل الاسم ورقم الهاتف والمدينة والعنوان بشكل صحيح.');
      return;
    }
    const normalizedPhone = normalizePhone(recipientPhone);
    if (!normalizedPhone) {
      setError('أدخل رقم هاتف صحيحًا: أرقام فقط (6 إلى 15 رقمًا)، ويمكن أن يبدأ بالرمز +.');
      return;
    }

    // A retry may reuse the key only for the identical order: the server returns the existing
    // order for a known key, so an edited quantity/address must get a fresh key.
    const signature = JSON.stringify([product.id, quantity, recipientName.trim(), normalizedPhone, shippingCity.trim(), shippingAddress.trim(), buyerNote.trim()]);
    let effectiveKey = idempotencyKey;
    if (keyedPayloadRef.current !== null && keyedPayloadRef.current !== signature) {
      effectiveKey = makeKey();
      setIdempotencyKey(effectiveKey);
    }
    keyedPayloadRef.current = signature;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    const payload = {
      items: [{ productId: product.id, quantity }],
      recipientName: recipientName.trim(),
      recipientPhone: normalizedPhone,
      shippingCity: shippingCity.trim(),
      shippingAddress: shippingAddress.trim(),
      buyerNote: buyerNote.trim() || undefined,
      idempotencyKey: effectiveKey,
    };
    try {
      const order = await createMarketplaceOrder(payload, accessToken, csrfToken);
      router.replace({ pathname: '/order-confirmation', params: { orderId: order.id, status: 'created' } });
    } catch (e) {
      // Queue only transport failures/unknown delivery outcomes; never replay a definitive API rejection.
      if (user.id && e instanceof ApiError && e.status === undefined) {
        try {
          await enqueueMarketplaceOrder(user.id, payload);
          router.replace({ pathname: '/order-confirmation', params: { status: 'queued' } });
          return;
        } catch (queueError) {
          setError(queueError instanceof Error ? queueError.message : 'تعذر حفظ الطلب دون اتصال.');
        }
      } else {
        setError(e instanceof Error ? e.message : 'تعذر إرسال الطلب. حاول مرة أخرى.');
        // Preserve the same idempotency key after ambiguous delivery or server errors.
        if (e instanceof ApiError && e.status !== undefined && e.status >= 400 && e.status < 500) setIdempotencyKey(makeKey());
      }
    } finally { submittingRef.current = false; setSubmitting(false); }
  };

  if (isRestoring) return <View style={styles.loading}><Spinner color={colors.brand}/><AppText style={styles.muted}>جارٍ التحقق من الجلسة…</AppText></View>;

  return (
    <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'ios' ? 12 : 0}>
      <PageShell title="إتمام الطلب">
        {loading ? <View style={styles.loading}><Spinner size="large" color={colors.brand}/><AppText style={styles.muted}>جارٍ تحميل المنتج…</AppText></View> : error && !product ? <>
          <Notice>{error}</Notice>
          {productId ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void load()} /> : null}
          <PrimaryButton label="رجوع" variant="ghost" onPress={() => goBack()} />
        </> : product ? <>
          <SectionCard>
            <View style={styles.productCard}>
              {product.images?.[0] ? <AppImage uri={product.images[0]} style={styles.image} resizeMode="cover"/> : <View style={styles.imagePlaceholder}><AppIcon name="image" size={30} color={colors.brandOnSoft} /></View>}
              <View style={styles.productInfo}>
                <AppText style={styles.productName}>{product.name}</AppText>
                <AppText style={styles.muted}>{product.store?.name ?? 'المتجر'}</AppText>
                <AppText style={styles.price}>{validPrice ? money(unitPrice) : 'السعر غير متاح'}</AppText>
                {product.availability && !outOfStock ? (
                  <AppText style={styles.muted}>
                    التوفر: {domainLabel('productAvailability', product.availability, product.availability)}
                    {product.stockQuantity != null && product.stockQuantity > 0 ? ` · المتبقي ${product.stockQuantity}` : ''}
                  </AppText>
                ) : null}
                {outOfStock ? <Notice tone="warning">نفدت الكمية</Notice> : null}
                <View style={styles.qty}>
                  <Pressable accessibilityRole="button" accessibilityLabel="زيادة الكمية" accessibilityState={{ disabled: outOfStock || quantity >= maxQuantity }} disabled={outOfStock || quantity >= maxQuantity} onPress={() => setQuantity((q) => Math.min(q + 1, maxQuantity))} style={({ pressed }) => [styles.qtyButton, (outOfStock || quantity >= maxQuantity) && styles.disabled, pressed && styles.pressed]}><AppText style={styles.qtyText}>+</AppText></Pressable>
                  <AppText style={styles.qtyNumber}>{quantity}</AppText>
                  <Pressable accessibilityRole="button" accessibilityLabel="تقليل الكمية" accessibilityState={{ disabled: quantity <= 1 }} disabled={quantity <= 1} onPress={() => setQuantity((q) => Math.max(1, q - 1))} style={({ pressed }) => [styles.qtyButton, quantity <= 1 && styles.disabled, pressed && styles.pressed]}><AppText style={styles.qtyText}>−</AppText></Pressable>
                </View>
              </View>
            </View>
          </SectionCard>

          <SectionCard>
            <AppText style={styles.sectionTitle}>بيانات الاستلام</AppText>
            <Field label="اسم المستلم" maxLength={160} value={recipientName} inputRef={nameRef} onChangeText={setRecipientName} placeholder="الاسم كما سيستلم الطلب" returnKeyType="next" onSubmitEditing={() => phoneRef.current?.focus()} />
            <Field label="رقم الهاتف" maxLength={40} value={recipientPhone} onChangeText={setRecipientPhone} placeholder="05xxxxxxxx" keyboardType="phone-pad" inputRef={phoneRef} returnKeyType="next" onSubmitEditing={() => cityRef.current?.focus()} />
            <Field label="المدينة" maxLength={100} value={shippingCity} onChangeText={setShippingCity} placeholder="المدينة" inputRef={cityRef} returnKeyType="next" onSubmitEditing={() => addressRef.current?.focus()} />
            <Field label="العنوان بالتفصيل" maxLength={500} value={shippingAddress} onChangeText={setShippingAddress} placeholder="الحي والشارع وأقرب معلم" inputRef={addressRef} returnKeyType="next" onSubmitEditing={() => noteRef.current?.focus()} />
            <Field label="ملاحظات للبائع (اختياري)" value={buyerNote} onChangeText={setBuyerNote} placeholder="تفاصيل إضافية للتسليم" multiline maxLength={1000} inputRef={noteRef} returnKeyType="done" />
          </SectionCard>

          <SectionCard>
            <AppText style={styles.sectionTitle}>ملخص الطلب</AppText>
            <View style={styles.summaryRow}><AppText style={styles.muted}>طريقة الدفع</AppText><AppText style={styles.value}>الدفع عند الاستلام</AppText></View>
            <View style={styles.summaryRow}><AppText style={styles.muted}>قيمة المنتجات</AppText><AppText style={styles.value}>{money(unitPrice)} × {quantity} = {money(total)}</AppText></View>
            <View style={styles.summaryRow}><AppText style={styles.muted}>التوصيل</AppText><AppText style={styles.value}>مجاني حاليًا</AppText></View>
            <View style={styles.divider}/>
            <View style={styles.summaryRow}><AppText style={styles.totalLabel}>الإجمالي النهائي</AppText><AppText style={styles.total}>{money(total)}</AppText></View>
            {error ? <Notice>{error}</Notice> : null}
            <PrimaryButton label="تأكيد الطلب" onPress={() => void submit()} busy={submitting} disabled={submitting || outOfStock || !validPrice} />
            <AppText style={styles.note}>لن يتم خصم مبلغ إلكتروني. سيؤكد المتجر توفر المنتج وتفاصيل التسليم.</AppText>
          </SectionCard>
        </> : null}
      </PageShell>
    </KeyboardAvoidingView>
  );
}

const createThemeStyles = (colors: ColorPalette) => ({
  keyboard: { flex: 1 },
  loading: { flex: 1, alignItems: 'center' as const, justifyContent: 'center' as const, gap: spacing.md, padding: spacing.xl },
  muted: { color: colors.muted, ...typography.caption, textAlign: 'right' as const },
  productCard: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.md },
  image: { width: 104, height: 112, borderRadius: radius.md, backgroundColor: colors.border },
  imagePlaceholder: { width: 104, height: 112, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center' as const, justifyContent: 'center' as const },
  productInfo: { flex: 1, alignItems: 'flex-start' as const, gap: spacing.sm },
  productName: { color: colors.ink, ...typography.bodyStrong, textAlign: 'right' as const },
  price: { color: colors.brand, ...typography.subtitle },
  pressed: { opacity: ux.pressedOpacity },
  qty: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.md },
  qtyButton:{width:44,height:44,minWidth:44,minHeight:44, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center' as const, justifyContent: 'center' as const },
  qtyText: { fontSize: fontSizes[20], fontWeight: fontWeights.bold, color: colors.brandOnSoft },
  qtyNumber: { ...typography.bodyStrong, color: colors.ink },
  sectionTitle: { color: colors.ink, ...typography.subtitle, textAlign: 'right' as const },
  summaryRow: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, gap: spacing.md },
  value: { color: colors.ink, ...typography.captionStrong, textAlign: 'right' as const, flexShrink: 1 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  totalLabel: { color: colors.ink, ...typography.bodyStrong },
  total: { color: colors.brand, ...typography.subtitle },
  note: { color: colors.muted, ...typography.caption, textAlign: 'right' as const },
  disabled: { opacity: ux.disabledOpacity },
});
