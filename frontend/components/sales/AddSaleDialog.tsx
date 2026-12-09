'use client';
import { isValidBuyerPhone, BUYER_PHONE_ERROR } from '@/lib/buyerPhone';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/shared/ui/Dialog';
import { Button } from '@/components/shared/ui/Button';
import { Input } from '@/components/shared/ui/Input';
import { useMyProducts } from '@/hooks/queries/useProducts';
import { useMyAds } from '@/hooks/queries/useAds';
import { useMyServiceListings } from '@/hooks/queries/useServiceListings';
import { useCreateSale } from '@/hooks/mutations/useSaleMutations';
import { useCustomerSearch, useCustomers } from '@/hooks/queries/useCustomers';
import { salesListQueryOptions } from '@/hooks/queries/useSales';
import { MixedPaymentForm, type PaymentPart } from './payments/MixedPaymentForm';
import { InstallmentForm, type InstallmentDraft } from './payments/InstallmentForm';
import type { SaleEntityType, SaleTransferMethod, CreateSalePayload } from '@/types/sale.types';
import type { Product } from '@/types/product.types';
import type { AdListItem } from '@/types/ad.types';
import type { ServiceListing } from '@/types/service.types';
import { formatMoney } from '@/lib/formatters';
import { ROUTES } from '@/lib/constants';
import { useAuthStore, selectUser } from '@/store/auth.store';
export interface SalePrefill { entityType?: SaleEntityType; entityId?: string; entityTitle?: string; entityImageUrl?: string | null; unitPrice?: number; storeId?: string; serviceRequestId?: string; buyerName?: string; buyerPhone?: string; customerId?: string; quantity?: number; }
interface Props { open: boolean; onOpenChange: (open: boolean) => void; prefill?: SalePrefill | null; }
function Label({ children }: { children: ReactNode }) {
  return <span className="text-sm font-medium">
    {children}
  </span>
}
;
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const num = (v: string | number | undefined | null) => Number(v ?? 0);
export function AddSaleDialog({ open, onOpenChange, prefill }: Props) {
  const [entityType, setEntityType] = useState<SaleEntityType>(prefill?.entityType ?? 'PRODUCT');
  const [entityId, setEntityId] = useState(prefill?.entityId ?? '');
  const [entityTitle, setEntityTitle] = useState(prefill?.entityTitle ?? '');
  const [image, setImage] = useState<string | null>(prefill?.entityImageUrl ?? null);
  const [storeId, setStoreId] = useState(prefill?.storeId ?? '');
  const [quantity, setQuantity] = useState(String(prefill?.quantity ?? 1));
  const [selectedStock, setSelectedStock] = useState<number | null>(null);
  const [unitPrice, setUnitPrice] = useState(prefill?.unitPrice == null ? '' : String(prefill.unitPrice));
  const [buyerName, setBuyerName] = useState(prefill?.buyerName ?? '');
  const [buyerPhone, setBuyerPhone] = useState(prefill?.buyerPhone ?? '');
  const [customerId, setCustomerId] = useState(prefill?.customerId ?? '');
  const [priceTouched, setPriceTouched] = useState(false);
  const [paymentMode, setPaymentMode] = useState<'full' | 'partial' | 'due' | 'installments'>('full');
  const [method, setMethod] = useState<SaleTransferMethod>('CASH');
  const [payments, setPayments] = useState<PaymentPart[]>([{ amount: '', method: 'CASH' }]);
  const [installments, setInstallments] = useState<InstallmentDraft[]>([]);
  const [note, setNote] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);
  const skipDraftSave = useRef(false);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const draftKey = userId ? `sale-draft:v1:${userId}` : null;
  const products = useMyProducts({ page: 1, limit: 100, status: 'ACTIVE' }, { enabled: open && entityType === 'PRODUCT' });
  const ads = useMyAds({ page: 1, limit: 100 }, { enabled: open && entityType === 'AD' });
  const services = useMyServiceListings({ page: 1, limit: 100, status: 'ACTIVE' }, { enabled: open && entityType === 'SERVICE' });
  const search = useCustomerSearch(buyerName || buyerPhone, open);
  const create = useCreateSale();
  // عملاء متكررون: أحدث العملاء شراءً، اختيارهم بنقرة واحدة.
  const recentQuery = useCustomers({ page: 1, limit: 20 }, open);
  const recentCustomers = useMemo(() => {
    const all = recentQuery.data?.items ?? [];
    const bought = all.filter(c => c.purchaseCount > 0);
    return (bought.length ? bought : all).slice(0, 5);
  }, [recentQuery.data]);
  // سعر العميل الأخير: آخر سعر بيع لهذا العميل لكل صنف (المبيعات مرتبة من الأحدث).
  const customerSales = useQuery({ ...salesListQueryOptions({ customerId, page: 1, limit: 50 }), enabled: open && Boolean(customerId) });
  const lastPriceByEntity = useMemo(() => {
    const map = new Map<string, number>();
    if (!customerId || customerSales.isPlaceholderData) return map;
    for (const sale of customerSales.data?.items ?? []) {
      const ids = [sale.entityId, ...(sale.items ?? []).map(i => i.entityId ?? i.productId)];
      const price = sale.items?.length === 1 ? Number(sale.items[0]?.unitPrice) : Number(sale.unitPrice);
      for (const id of ids) if (id && !map.has(id) && Number.isFinite(price)) map.set(id, price);
    }
    return map;
  }, [customerId, customerSales.data, customerSales.isPlaceholderData]);
  const lastPrice = entityId ? lastPriceByEntity.get(entityId) : undefined;
  useEffect(() => {
    if (!entityId || priceTouched || lastPrice == null) return;
    setUnitPrice(String(lastPrice));
  }, [entityId, priceTouched, lastPrice]);
  useEffect(() => {
    if (entityType !== 'PRODUCT' || !entityId) return;
    const x = (products.data?.items ?? []).find((a: Product) => a.id === entityId);
    if (x) setSelectedStock(x.stockQuantity ?? null);
  }, [entityType, entityId, products.data]);
  useEffect(() => {
    if (!open) return;
    setEntityType(prefill?.entityType ?? 'PRODUCT');
    setEntityId(prefill?.entityId ?? '');
    setEntityTitle(prefill?.entityTitle ?? '');
    setImage(prefill?.entityImageUrl ?? null);
    setStoreId(prefill?.storeId ?? '');
    setQuantity(String(prefill?.quantity ?? 1));
    setSelectedStock(null);
    setUnitPrice(prefill?.unitPrice == null ? '' : String(prefill.unitPrice));
    setPriceTouched(false);
    setBuyerName(prefill?.buyerName ?? '');
    setBuyerPhone(prefill?.buyerPhone ?? '');
    setCustomerId(prefill?.customerId ?? '');
    setPaymentMode('full');
    setMethod('CASH');
    setPayments([{ amount: '', method: 'CASH' }]);
    setInstallments([]);
    setNote('')
    // مسودة تلقائية: نسترجع آخر نموذج لم يُحفظ (فقط عند فتح نافذة بيع فارغة).
    setDraftRestored(false);
    skipDraftSave.current = true;
    if (!prefill && draftKey) {
      try {
        const d = JSON.parse(window.localStorage.getItem(draftKey) ?? 'null') as Record<string, unknown> | null;
        if (d && typeof d.at === 'number' && Date.now() - d.at < DRAFT_MAX_AGE_MS && (d.entityTitle || d.note)) {
          setEntityType((d.entityType as SaleEntityType) ?? 'PRODUCT');
          setEntityId(String(d.entityId ?? ''));
          setEntityTitle(String(d.entityTitle ?? ''));
          setImage((d.image as string | null) ?? null);
          setStoreId(String(d.storeId ?? ''));
          setQuantity(String(d.quantity ?? '1'));
          setUnitPrice(String(d.unitPrice ?? ''));
          setPriceTouched(true);
          setBuyerName(String(d.buyerName ?? ''));
          setBuyerPhone(String(d.buyerPhone ?? ''));
          setCustomerId(String(d.customerId ?? ''));
          setNote(String(d.note ?? ''));
          setDraftRestored(true);
        }
      } catch { /* storage unavailable or corrupt draft: start blank */ }
    }
  }, [open, prefill, draftKey]);
  useEffect(() => {
    if (!open || !draftKey || prefill) return;
    if (skipDraftSave.current) { skipDraftSave.current = false; return; }
    try {
      if (entityTitle.trim() || note.trim()) {
        window.localStorage.setItem(draftKey, JSON.stringify({ at: Date.now(), entityType, entityId, entityTitle, image, storeId, quantity, unitPrice, buyerName, buyerPhone, customerId, note }));
      } else {
        window.localStorage.removeItem(draftKey);
      }
    } catch { /* non-fatal */ }
  }, [open, prefill, draftKey, entityType, entityId, entityTitle, image, storeId, quantity, unitPrice, buyerName, buyerPhone, customerId, note]);
  const discardDraft = () => {
    try { if (draftKey) window.localStorage.removeItem(draftKey); } catch { /* non-fatal */ }
    setDraftRestored(false);
    setEntityType('PRODUCT'); setEntityId(''); setEntityTitle(''); setImage(null); setStoreId('');
    setQuantity('1'); setUnitPrice(''); setPriceTouched(false); setSelectedStock(null);
    setBuyerName(''); setBuyerPhone(''); setCustomerId(''); setNote('');
  };
  const safeQuantity = Number(quantity);
  const safeUnitPrice = Number(unitPrice);
  const quantityValid = Number.isInteger(safeQuantity) && safeQuantity >= 1;
  const priceValid = unitPrice.trim() !== '' && Number.isFinite(safeUnitPrice) && safeUnitPrice >= 0;
  const stockExceeded = entityType === 'PRODUCT' && selectedStock != null && quantityValid && safeQuantity > selectedStock;
  const total = useMemo(() => Math.round(Math.max(0, num(quantity)) * Math.max(0, num(unitPrice)) * 100) / 100, [quantity, unitPrice]);
  const mixedTotal = payments.reduce((s, p) => s + num(p.amount), 0);
  const resolvedPaid = paymentMode === 'full' ? total : paymentMode === 'partial' ? Math.min(total, mixedTotal) : 0;
  const due = Math.max(0, Math.round((total - resolvedPaid) * 100) / 100);
  const installmentsTotal = installments.reduce((s, p) => s + p.amount, 0);
  function selectEntity(id: string) {
    setEntityId(id);
    setPriceTouched(false);
    if (entityType === 'PRODUCT') {
      const x = (products.data?.items ?? []).find((a: Product) => a.id === id);
      if (x) {
        setEntityTitle(x.name);
        setUnitPrice(x.price);
        setSelectedStock(x.stockQuantity ?? null);
        setImage(x.images?.[0] ?? null);
        setStoreId(x.storeId);
      }
    } else if (entityType === 'AD') {
      const x = (ads.data?.items ?? []).find((a: AdListItem) => a.id === id);
      if (x) {
        setEntityTitle(x.title);
        setUnitPrice(String(x.price));
        setImage(x.images?.[0] ?? null);
        setStoreId('');
      }
    } else {
      const x = (services.data?.items ?? []).find((a: ServiceListing) => a.id === id);
      if (x) {
        setEntityTitle(x.title);
        setUnitPrice(x.price ?? '0');
        setImage(x.images?.[0] ?? null);
        setStoreId('');
      }
    }
  }
  const phoneInvalid = !isValidBuyerPhone(buyerPhone);
  const submit = async (another = false) => {
    if (phoneInvalid) return;
    const actualPaid = paymentMode === 'full' ? total : paymentMode === 'partial' ? mixedTotal : 0;
    if (!entityTitle.trim() || !quantityValid || !priceValid || stockExceeded || total <= 0 || actualPaid > total || (paymentMode === 'partial' && (mixedTotal <= 0 || mixedTotal > total)) || (paymentMode === 'installments' && (!installments.length || Math.abs(installmentsTotal - total) > 0.009))) return;
    const payload: CreateSalePayload = { ...(storeId ? { storeId } : {}), entityType, ...(entityId ? { entityId } : {}), entityTitle: entityTitle.trim(), entityImageUrl: image, quantity: Math.max(1, Math.floor(num(quantity))), unitPrice: num(unitPrice), buyerName: buyerName.trim() || 'عميل نقدي', buyerPhone: buyerPhone.trim() || null, ...(customerId ? { customerId } : {}), ...(prefill?.serviceRequestId ? { serviceRequestId: prefill.serviceRequestId } : {}), paymentStatus: actualPaid >= total ? 'PAID' : actualPaid > 0 ? 'PARTIAL' : 'UNPAID', paidAmount: actualPaid, dueDate: actualPaid < total ? new Date(Date.now() + 30 * 86400000).toISOString() : null, note: note.trim() || null, ...(actualPaid > 0 ? (paymentMode === 'partial' ? { payments: payments.filter(p => num(p.amount) > 0).map(p => ({ amount: num(p.amount), method: p.method, transferRef: p.transferRef })) } : { payment: { amount: actualPaid, method } }) : {}), ...(paymentMode === 'installments' ? { installments } : {}) };
    const finish = () => {
      try { if (draftKey) window.localStorage.removeItem(draftKey); } catch { /* non-fatal */ }
      if (!another) { onOpenChange(false); return; }
      // حفظ وبيع آخر لنفس العميل: نبقي العميل ونفرّغ بقية النموذج.
      setEntityId(''); setEntityTitle(''); setImage(null); setStoreId(''); setQuantity('1'); setUnitPrice('');
      setSelectedStock(null); setPriceTouched(false); setPaymentMode('full'); setMethod('CASH');
      setPayments([{ amount: '', method: 'CASH' }]); setInstallments([]); setNote('');
      window.setTimeout(() => document.getElementById('add-sale-top')?.scrollIntoView({ block: 'start' }), 0);
    };
    try {
      await create.mutateAsync(payload);
      finish();
    } catch (error) {
      if ((error as { code?: string })?.code === 'OFFLINE_SALE_QUEUED') finish(); else throw error;
    }
  };
  const canSubmit = !(!entityTitle.trim() || !quantityValid || !priceValid || stockExceeded || total <= 0 || (entityType !== 'FREE' && !entityId) || (paymentMode === 'partial' && (mixedTotal <= 0 || mixedTotal > total)) || (paymentMode === 'installments' && (!installments.length || Math.abs(installmentsTotal - total) > 0.009)));
  const picker = entityType === 'PRODUCT' ? products.data?.items ?? [] : entityType === 'AD' ? ads.data?.items ?? [] : services.data?.items ?? [];
  return <Dialog open={open} onOpenChange={v => {
    if (!create.isPending) onOpenChange(v)
  }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" dir="rtl">
      <DialogHeader>
        <DialogTitle>تسجيل بيع جديد</DialogTitle>
        <DialogDescription>سجّل البيع والدفع والفاتورة من نفس النافذة.</DialogDescription>
      </DialogHeader>
      <div className="space-y-5">
        {draftRestored ? <div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
          <span>استرجعنا مسودة بيع لم تُحفظ.</span>
          <Button type="button" size="sm" variant="ghost" onClick={discardDraft}>تجاهل المسودة</Button>
        </div> : null}
        <div id="add-sale-top" className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="نوع البيع">
          {([['PRODUCT', 'منتج'], ['AD', 'إعلان'], ['SERVICE', 'خدمة'], ['FREE', 'مخصص']] as const).map(([v, l]) => <Button key={v} type="button" className="min-h-11" variant={entityType === v ? 'default' : 'outline'} aria-pressed={entityType === v} onClick={() => {
            setEntityType(v);
            setEntityId('');
            setEntityTitle('');
            setUnitPrice('');
            setSelectedStock(null);
            setStoreId('');
          }}>
            {l}
          </Button>)}
        </div>
        {entityType === 'FREE' ? <div className="space-y-2">
          <Label>اسم البيع *</Label>
          <Input value={entityTitle} maxLength={160} onChange={e => setEntityTitle(e.target.value)} placeholder="مثال: خدمة توصيل أو منتج غير مسجل" aria-label="اسم البيع المخصص" />
        </div> : <div className="space-y-2">
          <Label>العنصر *</Label>
          <select value={entityId} onChange={e => selectEntity(e.target.value)} className="h-11 w-full rounded-md border bg-background px-3" aria-label="اختر العنصر المراد بيعه">
            <option value="">اختر {entityType === 'PRODUCT' ? 'المنتج' : entityType === 'AD' ? 'الإعلان' : 'الخدمة'}</option>
            {picker.map((x: any) => <option key={x.id} value={x.id}>
              {x.name ?? x.title}
            </option>)}
          </select>
          {!picker.length ? <p className="text-xs text-muted-foreground">
            {entityType === 'PRODUCT' ? 'لا توجد منتجات نشطة متاحة. يمكنك اختيار «مخصص» لتسجيل بيع يدوي.' : entityType === 'AD' ? 'لا توجد إعلانات متاحة للبيع حاليًا.' : 'لا توجد خدمات نشطة متاحة. يمكنك اختيار «مخصص» إذا كان البيع غير مسجل.'}
          </p> : null}
        </div>}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label>الكمية *</Label>
            <Input type="number" min="1" step="1" inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} aria-invalid={!quantityValid} />
            {!quantityValid ? <p className="text-xs text-destructive">أدخل كمية صحيحة لا تقل عن 1.</p> : null}
          </div>
          <div className="space-y-1">
            <Label>سعر الوحدة (₪) *</Label>
            <Input type="number" min="0" step="0.01" inputMode="decimal" value={unitPrice} onChange={e => { setPriceTouched(true); setUnitPrice(e.target.value) }} aria-invalid={priceTouched && !priceValid} />
            {lastPrice != null && customerId ? <p className="text-xs text-primary">آخر سعر بعته لهذا العميل لهذا الصنف.</p> : null}
            {priceTouched && !priceValid ? <p className="text-xs text-destructive">أدخل سعرًا صحيحًا يساوي صفرًا أو أكثر.</p> : null}
          </div>
          <div className="col-span-2 rounded-lg border bg-muted/40 p-3">
            <span className="text-xs text-muted-foreground">إجمالي البيع</span>
            <strong className="mt-1 block text-lg">{formatMoney(total)}</strong>
            <span className="text-xs text-muted-foreground">
              {quantityValid ? `${safeQuantity} × ${formatMoney(priceValid ? safeUnitPrice : 0)}` : 'تحقق من الكمية والسعر'}
            </span>
          </div>
        </div>
        {stockExceeded ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">الكمية المطلوبة ({safeQuantity}) أكبر من المخزون المتاح ({selectedStock}). قلّل الكمية قبل التسجيل أو <Link href={ROUTES.myStoreInventory} target="_blank" rel="noopener" className="font-bold underline">حدّث المخزون</Link>.</p> : entityType === 'PRODUCT' && selectedStock != null && selectedStock <= 5 ? <p className="rounded-lg border border-warning/40 bg-warning/10 p-2 text-xs">تنبيه: المتبقي في المخزون {selectedStock} فقط. <Link href={ROUTES.myStoreInventory} target="_blank" rel="noopener" className="font-bold underline">حدّث المخزون</Link></p> : null}
        <div className="space-y-3 rounded-2xl border border-border/70 p-4">
          <div>
            <strong>العميل والدفع</strong>
            <p className="mt-1 text-xs text-muted-foreground">يمكنك ترك بيانات العميل فارغة لتسجيل البيع كعميل نقدي.</p>
          </div>
          {recentCustomers.length ? <div className="flex flex-wrap gap-2" role="group" aria-label="عملاء متكررون">
            {recentCustomers.map(c => <Button key={c.id} type="button" size="sm" className="max-w-full truncate rounded-full" variant={customerId === c.id ? 'default' : 'outline'} aria-pressed={customerId === c.id} onClick={() => {
              setCustomerId(c.id);
              setBuyerName(c.name);
              setBuyerPhone(c.phone ?? '')
            }}>
              {c.name}
            </Button>)}
          </div> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="relative">
              <Label>العميل</Label>
              <Input value={buyerName} onChange={e => {
                setBuyerName(e.target.value);
                setCustomerId('')
              }} placeholder="اسم العميل" />
              {search.data?.length ? <div className="absolute top-full z-20 mt-1 w-full rounded-lg border bg-popover p-1 shadow">
                {search.data.map(c => <button key={c.id} type="button" className="block w-full p-2 text-start text-sm hover:bg-muted" onClick={() => {
                  setCustomerId(c.id);
                  setBuyerName(c.name);
                  setBuyerPhone(c.phone ?? '')
                }}>
                  {c.name}
                  {c.phone ? ` · ${c.phone}` : ''}
                </button>)}
              </div> : null}
            </div>
            <div>
              <Label>الجوال</Label>
              <Input dir="ltr" value={buyerPhone} onChange={e => {
                setBuyerPhone(e.target.value);
                setCustomerId('')
              }} aria-invalid={phoneInvalid || undefined} />
              {phoneInvalid ? <p className="mt-1 text-xs text-destructive" role="alert">{BUYER_PHONE_ERROR}</p> : null}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="طريقة تسديد البيع">
            {([['full', 'دفع كامل'], ['partial', 'دفع جزئي'], ['due', 'آجل'], ['installments', 'تقسيط']] as const).map(([v, l]) => <Button key={v} type="button" className="min-h-11" variant={paymentMode === v ? 'default' : 'outline'} aria-pressed={paymentMode === v} onClick={() => setPaymentMode(v)}>
              {l}
            </Button>)}
          </div>
          {paymentMode === 'full' ? <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>طريقة الدفع</Label>
              <select value={method} onChange={e => setMethod(e.target.value as SaleTransferMethod)} className="h-10 w-full rounded-md border bg-background px-3">
                <option value="CASH">نقدي</option>
                <option value="JAWWAL_PAY">جوال باي</option>
                <option value="BANK_PALESTINE">بنك فلسطين</option>
                <option value="PALPAY">PalPay</option>
                <option value="CARD">بطاقة</option>
                <option value="OTHER">أخرى</option>
              </select>
            </div>
            <div className="rounded-lg bg-muted/40 p-3 text-sm">المدفوع <strong>{formatMoney(total)}</strong></div>
          </div> : null}
          {paymentMode === 'partial' ? <MixedPaymentForm payments={payments} onChange={setPayments} total={total} /> : null}
          {paymentMode === 'installments' ? <><div className="text-sm">دفعة أولى: 0 ₪ · المتبقي: {formatMoney(total)}</div><InstallmentForm due={total} onChange={setInstallments} />{installments.length ? <div className="text-xs text-muted-foreground">تم اعتماد {installments.length} أقساط بمجموع {formatMoney(installmentsTotal)}</div> : null}</> : null}
          <div className="flex justify-between border-t pt-3 text-sm">
            <span>
              {paymentMode === 'installments' ? 'المغطى بالأقساط' : 'المتبقي على العميل'}
            </span>
            <strong>{formatMoney((paymentMode === 'installments' ? Math.max(0, total - installmentsTotal) : due))}</strong>
          </div>
          {paymentMode === 'installments' && installments.length && Math.abs(installmentsTotal - total) > 0.009 ? <p className="text-xs text-destructive">يجب أن يساوي مجموع الأقساط إجمالي البيع ({formatMoney(total)}).</p> : null}
        </div>
        <div className="space-y-1">
          <Label>ملاحظة (اختياري)</Label>
          <Input value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="تفاصيل إضافية عن البيع" />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
        {buyerName.trim() ? <Button variant="outline" disabled={!canSubmit || create.isPending} onClick={() => void submit(true)}>حفظ وبيع آخر لنفس العميل</Button> : null}
        <Button loading={create.isPending} loadingText="جارٍ تسجيل البيع…" disabled={!canSubmit} onClick={() => void submit()}>تسجيل البيع</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
