import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { Field, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { radius, spacing } from '@/theme/tokens';
import { formatDate, formatMoney } from '@/lib/formatters';
import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import {
  fetchCustomers,
  removeSaleReturn,
  scheduleSaleInstallments,
  updateSale,
  type CustomerRow,
  type UpdateSaleInput,
} from './sales-extra.api';

type SaleLite = {
  id: string;
  currency: string;
  buyerName: string;
  buyerPhone?: string | null;
  note?: string | null;
  quantity: number;
  unitPrice: number | string;
  dueAmount: number | string;
  refundedAmount: number | string;
  customer?: { id: string; name: string } | null;
  items?: Array<{ id: string }>;
  returns?: Array<{ id: string; quantity: number; refundAmount: number | string; reason?: string | null; createdAt: string }>;
  installments?: Array<{ amount: number | string; paidAmount: number | string; status: string }>;
};

type Props = {
  sale: SaleLite;
  getAccessToken: () => string | null | undefined;
  csrfToken?: string | null;
  ownerId?: string | null;
  onChanged: () => Promise<void> | void;
};

type Mode = null | 'edit' | 'schedule' | { kind: 'return'; id: string };

const REASON_MIN = 3;
const num = (value: string) => Number(normalizeNumericInput(value));
const dateAfter = (days: number) => {
  const d = new Date(); d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const isValidDateOnly = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const monthlyDate = (start: string, offset: number) => {
  const [y, m, d] = start.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, lastDay), 12)).toISOString();
};

export function SaleManagement({ sale, getAccessToken, csrfToken, ownerId, onChanged }: Props) {
  const { colors } = useAppTheme();
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  // edit form
  const [buyerName, setBuyerName] = useState(sale.buyerName);
  const [buyerPhone, setBuyerPhone] = useState(sale.buyerPhone ?? '');
  const [note, setNote] = useState(sale.note ?? '');
  const [unitPrice, setUnitPrice] = useState(String(Number(sale.unitPrice)));
  const [quantity, setQuantity] = useState(String(sale.quantity));
  const [reason, setReason] = useState('');
  const [customerChange, setCustomerChange] = useState<{ id: string | null; name: string } | undefined>(undefined);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerOptions, setCustomerOptions] = useState<CustomerRow[]>([]);

  // schedule form
  const [count, setCount] = useState('3');
  const [firstDate, setFirstDate] = useState(dateAfter(30));

  const canEditMoney = (sale.items?.length ?? 0) <= 1 && Number(sale.refundedAmount) === 0;
  const openInstallments = (sale.installments ?? []).reduce(
    (sum, row) => sum + (row.status === 'PAID' ? 0 : Math.max(Number(row.amount) - Number(row.paidAmount ?? 0), 0)), 0);
  const schedulable = Math.round(Math.max(Number(sale.dueAmount) - openInstallments, 0) * 100) / 100;

  useEffect(() => {
    if (mode !== 'edit') return;
    const token = getAccessToken();
    if (!token) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchCustomers(token, customerQuery.trim(), 1, controller.signal, ownerId)
        .then(result => { if (!controller.signal.aborted) setCustomerOptions(result.items.slice(0, 8)); })
        .catch(() => { /* optional helper */ });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [mode, customerQuery, getAccessToken, ownerId]);

  const openEdit = () => {
    setBuyerName(sale.buyerName); setBuyerPhone(sale.buyerPhone ?? ''); setNote(sale.note ?? '');
    setUnitPrice(String(Number(sale.unitPrice))); setQuantity(String(sale.quantity));
    setReason(''); setCustomerChange(undefined); setCustomerQuery(''); setError(''); setMessage('');
    setMode(mode === 'edit' ? null : 'edit');
  };

  const run = async (action: (token: string) => Promise<unknown>, success: string) => {
    const token = getAccessToken();
    if (!token) { setError('انتهت الجلسة؛ سجّل الدخول مجددًا.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await action(token);
      setMode(null); setReason('');
      setMessage(success);
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر تنفيذ العملية.');
    } finally { setBusy(false); }
  };

  const submitEdit = () => {
    const patch: UpdateSaleInput = {};
    const trimmedName = buyerName.trim();
    if (!trimmedName) { setError('اسم المشتري مطلوب.'); return; }
    if (trimmedName !== sale.buyerName) patch.buyerName = trimmedName;
    if (buyerPhone.trim() !== (sale.buyerPhone ?? '')) patch.buyerPhone = buyerPhone.trim() || null;
    if (note.trim() !== (sale.note ?? '')) patch.note = note.trim() || null;
    if (canEditMoney) {
      const price = num(unitPrice); const qty = num(quantity);
      if (!Number.isFinite(price) || price < 0) { setError('أدخل سعر وحدة صالحًا.'); return; }
      if (!Number.isInteger(qty) || qty < 1) { setError('أدخل كمية صحيحة.'); return; }
      if (price !== Number(sale.unitPrice)) patch.unitPrice = price;
      if (qty !== sale.quantity) patch.quantity = qty;
    }
    if (customerChange !== undefined) patch.customerId = customerChange.id;
    if (Object.keys(patch).length === 0) { setError('لم يتغير شيء لحفظه.'); return; }
    const sensitive = patch.unitPrice !== undefined || patch.quantity !== undefined || patch.customerId !== undefined;
    const trimmedReason = reason.trim();
    if ((sensitive || trimmedReason) && trimmedReason.length < REASON_MIN) {
      setError(sensitive ? 'سبب التعديل مطلوب عند تغيير السعر أو الكمية أو العميل (3 أحرف على الأقل).' : 'السبب 3 أحرف على الأقل.'); return;
    }
    if (trimmedReason) patch.reason = trimmedReason;
    void run(token => updateSale(sale.id, patch, token, csrfToken, ownerId), 'تم حفظ التعديل وتحديث الأرصدة، وسُجّل في سجل التعديلات.');
  };

  const submitSchedule = () => {
    const n = num(count);
    if (!Number.isInteger(n) || n < 1 || n > 60) { setError('عدد الأقساط بين 1 و60.'); return; }
    if (schedulable <= 0) { setError('لا يوجد رصيد غير مجدول.'); return; }
    if (!isValidDateOnly(firstDate)) { setError('أدخل تاريخًا حقيقيًا بصيغة YYYY-MM-DD.'); return; }
    const cents = Math.round(schedulable * 100); const base = Math.floor(cents / n); const rest = cents - base * n;
    const installments = Array.from({ length: n }, (_, i) => ({ amount: (base + (i < rest ? 1 : 0)) / 100, dueDate: monthlyDate(firstDate, i) }));
    if (installments.some(row => row.amount <= 0)) { setError('عدد الأقساط أكبر من الرصيد القابل للتقسيط.'); return; }
    void run(token => scheduleSaleInstallments(sale.id, installments, token, csrfToken, ownerId), 'تمت جدولة الأقساط.');
  };

  const submitReturnCancel = (returnId: string) => {
    const trimmed = reason.trim();
    if (trimmed.length < REASON_MIN) { setError('سبب الإلغاء مطلوب (3 أحرف على الأقل).'); return; }
    void run(token => removeSaleReturn(sale.id, returnId, trimmed, token, csrfToken, ownerId), 'أُلغي المرتجع وأُعيد المبلغ للبيع وسُحبت الكمية من المخزون.');
  };

  const chip = (label: string, selected: boolean, onPress: () => void, key: string) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.brandSoft : colors.surface }}>
      <Text tone={selected ? 'brand' : 'ink'}>{label}</Text>
    </Pressable>
  );

  const reasonField = (label: string) => <Field label={label} value={reason} onChangeText={setReason} multiline maxLength={500} placeholder="يُحفظ في سجل لا يمكن تغييره" />;
  const returns = sale.returns ?? [];
  const currentCustomer = customerChange === undefined ? (sale.customer?.name ?? 'غير مرتبط بعميل') : (customerChange.id ? customerChange.name : 'غير مرتبط بعميل');

  return (
    <SectionCard>
      <Text tone="ink" strong size={16}>تعديل وإدارة البيع</Text>
      {message ? <Notice tone="success">{message}</Notice> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <View style={{ flex: 1, minWidth: 140 }}><PrimaryButton label={mode === 'edit' ? 'إغلاق التعديل' : 'تعديل البيع'} variant="secondary" disabled={busy} onPress={openEdit} /></View>
        <View style={{ flex: 1, minWidth: 140 }}><PrimaryButton label="جدولة أقساط" variant="secondary" disabled={busy || schedulable <= 0} onPress={() => { setError(''); setMessage(''); setMode(mode === 'schedule' ? null : 'schedule'); }} /></View>
      </View>

      {mode === 'edit' ? (
        <View style={{ gap: spacing.sm }}>
          <Field label="اسم المشتري" value={buyerName} onChangeText={setBuyerName} maxLength={160} />
          <Field label="هاتف المشتري" value={buyerPhone} onChangeText={setBuyerPhone} keyboardType="phone-pad" maxLength={40} />
          {canEditMoney ? (
            <>
              <Field label="سعر الوحدة" value={unitPrice} onChangeText={v => setUnitPrice(normalizeNumericInput(v))} keyboardType="decimal-pad" />
              <Field label="الكمية" value={quantity} onChangeText={v => setQuantity(normalizeNumericInput(v))} keyboardType="number-pad" />
            </>
          ) : <Notice tone="muted">السعر والكمية يُعدَّلان فقط في بيع بصنف واحد بلا مرتجعات. ألغِ المرتجعات أولًا إن وُجدت.</Notice>}
          <Text tone="ink" strong>العميل المرتبط: {currentCustomer}</Text>
          <Field label="بحث عن عميل لربطه بالبيع" value={customerQuery} onChangeText={setCustomerQuery} placeholder="الاسم أو الهاتف" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {customerOptions.map(c => chip(c.name, customerChange?.id === c.id, () => setCustomerChange({ id: c.id, name: c.name }), c.id))}
            {sale.customer || customerChange?.id ? chip('فصل عن العميل', customerChange !== undefined && customerChange.id === null, () => setCustomerChange({ id: null, name: '' }), 'detach') : null}
          </View>
          <Field label="ملاحظات" value={note} onChangeText={setNote} multiline maxLength={1000} />
          {reasonField('سبب التعديل (إلزامي عند تغيير السعر أو الكمية أو العميل)')}
          {error ? <Notice>{error}</Notice> : null}
          <PrimaryButton label="حفظ التعديل" busy={busy} disabled={busy} onPress={submitEdit} />
        </View>
      ) : null}

      {mode === 'schedule' ? (
        <View style={{ gap: spacing.sm }}>
          <Text tone="muted">الرصيد القابل للتقسيط: {formatMoney(schedulable, sale.currency)}</Text>
          <Field label="عدد الأقساط" value={count} onChangeText={v => setCount(normalizeNumericInput(v))} keyboardType="number-pad" />
          <Field label="تاريخ أول قسط (YYYY-MM-DD)" value={firstDate} onChangeText={setFirstDate} maxLength={10} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {([['بعد أسبوع', 7], ['بعد 15 يومًا', 15], ['بعد شهر', 30]] as const).map(([label, days]) => chip(label, firstDate === dateAfter(days), () => setFirstDate(dateAfter(days)), `d-${days}`))}
          </View>
          <Text tone="muted">قسط تقريبي: {formatMoney(schedulable / Math.max(1, num(count) || 1), sale.currency)}</Text>
          {error ? <Notice>{error}</Notice> : null}
          <PrimaryButton label="تأكيد الجدولة" busy={busy} disabled={busy} onPress={submitSchedule} />
        </View>
      ) : null}

      {returns.length ? (
        <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
          <Text tone="ink" strong>المرتجعات المسجلة</Text>
          {returns.map(item => (
            <View key={item.id} style={{ gap: spacing.xs, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text tone="ink">كمية {item.quantity} · استرداد {formatMoney(item.refundAmount, sale.currency)}</Text>
              <Text tone="muted" size={12}>{formatDate(item.createdAt, 'dateTime')}</Text>
              {typeof mode === 'object' && mode?.kind === 'return' && mode.id === item.id ? (
                <View style={{ gap: spacing.sm }}>
                  {reasonField('سبب إلغاء المرتجع (إلزامي)')}
                  {error ? <Notice>{error}</Notice> : null}
                  <PrimaryButton label="تأكيد إلغاء المرتجع" variant="danger" busy={busy} disabled={busy} onPress={() => submitReturnCancel(item.id)} />
                  <PrimaryButton label="تراجع" variant="secondary" disabled={busy} onPress={() => { setMode(null); setReason(''); setError(''); }} />
                </View>
              ) : <PrimaryButton label="إلغاء هذا المرتجع" size="sm" variant="secondary" disabled={busy} onPress={() => { setReason(''); setError(''); setMessage(''); setMode({ kind: 'return', id: item.id }); }} />}
            </View>
          ))}
        </View>
      ) : null}
    </SectionCard>
  );
}
