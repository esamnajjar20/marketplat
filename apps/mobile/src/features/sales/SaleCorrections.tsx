import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { Field, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { spacing } from '@/theme/tokens';
import { formatDate, formatMoney } from '@/lib/formatters';
import { domainLabel } from '@/lib/status-labels';
import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import {
  deleteInstallment,
  fetchSalesAuditLog,
  updateInstallment,
  updateSalePayment,
  voidSalePayment,
  type SalesAuditEntryRow,
  type SaleTransferMethod,
} from './sales-extra.api';

type PaymentRow = { id: string; amount: number | string; method?: string; note?: string | null; paidAt: string };
type InstallmentRowLite = { id: string; installmentNo: number; amount: number | string; paidAmount: number | string; dueDate: string; status: string };

type Props = {
  saleId: string;
  currency: string;
  payments: PaymentRow[];
  installments: InstallmentRowLite[];
  getAccessToken: () => string | null | undefined;
  csrfToken?: string | null;
  ownerId?: string | null;
  /** Reload the sale after a successful correction. */
  onChanged: () => Promise<void> | void;
};

type Editor =
  | { kind: 'payment-edit'; id: string; amount: string; method: SaleTransferMethod; reason: string }
  | { kind: 'payment-void'; id: string; reason: string }
  | { kind: 'installment-edit'; id: string; amount: string; dueDate: string; reason: string }
  | { kind: 'installment-delete'; id: string; reason: string };

const methods: Array<{ value: SaleTransferMethod; label: string }> = [
  { value: 'CASH', label: 'نقدي' }, { value: 'JAWWAL_PAY', label: 'جوال باي' },
  { value: 'BANK_PALESTINE', label: 'بنك فلسطين' }, { value: 'PALPAY', label: 'PalPay' },
  { value: 'CARD', label: 'بطاقة' }, { value: 'OTHER', label: 'أخرى' },
];

const auditLabels: Record<SalesAuditEntryRow['action'], string> = {
  PAYMENT_UPDATED: 'تعديل دفعة',
  PAYMENT_VOIDED: 'إلغاء دفعة',
  INSTALLMENT_UPDATED: 'تعديل قسط',
  INSTALLMENT_DELETED: 'حذف قسط',
  INSTALLMENTS_SCHEDULED: 'جدولة أقساط',
  SALE_UPDATED: 'تعديل بيع',
  SALE_DELETED: 'حذف بيع',
  RETURN_VOIDED: 'إلغاء مرتجع',
  CUSTOMER_UPDATED: 'تعديل عميل',
  CUSTOMER_DELETED: 'حذف عميل',
};

const REASON_HELP = 'اكتب سبب التعديل (3 أحرف على الأقل). يُحفظ في سجل لا يمكن تغييره أو حذفه.';

const FIELD_LABELS: Record<string, string> = {
  amount: 'المبلغ', method: 'وسيلة الدفع', transferRef: 'مرجع التحويل', paidAt: 'تاريخ الدفع',
  buyerName: 'اسم المشتري', buyerPhone: 'هاتف المشتري', note: 'ملاحظات', internalNote: 'ملاحظة داخلية',
  dueDate: 'تاريخ الاستحقاق', soldAt: 'تاريخ البيع', unitPrice: 'سعر الوحدة', quantity: 'الكمية',
  totalPrice: 'الإجمالي', dueAmount: 'المتبقي', customerId: 'العميل',
  name: 'الاسم', phone: 'الهاتف', email: 'البريد', address: 'العنوان',
};
const MONEY_FIELDS = new Set(['amount', 'unitPrice', 'totalPrice', 'dueAmount']);
const DATE_FIELDS = new Set(['paidAt', 'dueDate', 'soldAt']);
type Snapshot = Record<string, unknown>;

function diffLines(before: Snapshot | null | undefined, after: Snapshot | null | undefined, currency: string): string[] {
  const show = (key: string, value: unknown) => {
    if (value === null || value === undefined || value === '') return '—';
    if (MONEY_FIELDS.has(key)) return formatMoney(value as number | string, currency);
    if (DATE_FIELDS.has(key)) return formatDate(String(value), 'date');
    if (key === 'method') return domainLabel('paymentMethod', String(value), String(value));
    return String(value);
  };
  const keys = Object.keys({ ...(before ?? {}), ...(after ?? {}) }).filter(key => FIELD_LABELS[key]);
  return keys
    .filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
    .map(key => `${FIELD_LABELS[key]}: ${show(key, before?.[key])} ← ${show(key, after?.[key])}`);
}

function describeChange(entry: SalesAuditEntryRow, currency: string): string {
  const before = entry.before as Snapshot | null | undefined;
  const after = entry.after as Snapshot | null | undefined;
  if (entry.action === 'PAYMENT_UPDATED')
    return diffLines(before?.payment as Snapshot | undefined, after?.payment as Snapshot | undefined, currency).join('\n');
  if (entry.action === 'PAYMENT_VOIDED' && before?.payment)
    return `المبلغ الملغى: ${formatMoney((before.payment as Snapshot).amount as number | string, currency)}`;
  if (entry.action === 'INSTALLMENT_UPDATED') return diffLines(before, after, currency).join('\n');
  if (entry.action === 'INSTALLMENT_DELETED' && before) return `قيمة القسط المحذوف: ${formatMoney(before.amount as number | string, currency)}`;
  if (entry.action === 'RETURN_VOIDED' && before?.return)
    return `الاسترداد الملغى: ${formatMoney((before.return as Snapshot).refundAmount as number | string, currency)}`;
  if (entry.action === 'INSTALLMENTS_SCHEDULED' && Array.isArray(after?.added)) return `أُضيف ${after.added.length} قسط`;
  if (entry.action === 'SALE_UPDATED' || entry.action === 'CUSTOMER_UPDATED') return diffLines(before, after, currency).join('\n');
  return '';
}

export function SaleCorrections({ saleId, currency, payments, installments, getAccessToken, csrfToken, ownerId, onChanged }: Props) {
  const { colors } = useAppTheme();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [audit, setAudit] = useState<SalesAuditEntryRow[] | null>(null);
  const [auditError, setAuditError] = useState('');
  const [auditBusy, setAuditBusy] = useState(false);

  const loadAudit = useCallback(async () => {
    const token = getAccessToken();
    if (!token) return;
    setAuditBusy(true); setAuditError('');
    try { setAudit(await fetchSalesAuditLog({ saleId }, token, ownerId)); }
    catch (cause) { setAuditError(cause instanceof Error ? cause.message : 'تعذر تحميل سجل التعديلات.'); }
    finally { setAuditBusy(false); }
  }, [getAccessToken, ownerId, saleId]);

  const submit = async () => {
    const token = getAccessToken();
    if (!token || !editor) return;
    const reason = editor.reason.trim();
    if (reason.length < 3) { setError('سبب التعديل مطلوب (3 أحرف على الأقل).'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      if (editor.kind === 'payment-edit') {
        const amount = Number(normalizeNumericInput(editor.amount));
        if (!Number.isFinite(amount) || amount <= 0) { setError('أدخل مبلغًا صحيحًا أكبر من صفر.'); setBusy(false); return; }
        await updateSalePayment(saleId, editor.id, { amount, method: editor.method, reason }, token, csrfToken, ownerId);
        setMessage('تم تعديل الدفعة وتحديث الدين، وسُجّل التعديل.');
      } else if (editor.kind === 'payment-void') {
        await voidSalePayment(saleId, editor.id, reason, token, csrfToken, ownerId);
        setMessage('تم إلغاء الدفعة وإعادة المبلغ إلى الدين، وسُجّل الإلغاء.');
      } else if (editor.kind === 'installment-edit') {
        const amount = Number(normalizeNumericInput(editor.amount));
        if (!Number.isFinite(amount) || amount <= 0) { setError('أدخل مبلغ قسط صحيحًا.'); setBusy(false); return; }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(editor.dueDate) || Number.isNaN(Date.parse(editor.dueDate))) { setError('صيغة التاريخ: 2026-12-31'); setBusy(false); return; }
        await updateInstallment(editor.id, { amount, dueDate: new Date(`${editor.dueDate}T12:00:00`).toISOString(), reason }, token, csrfToken, ownerId);
        setMessage('تم تعديل القسط وسُجّل التعديل.');
      } else {
        await deleteInstallment(editor.id, reason, token, csrfToken, ownerId);
        setMessage('تم حذف القسط وسُجّل الحذف.');
      }
      setEditor(null);
      await onChanged();
      if (audit) await loadAudit();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر تنفيذ العملية.');
    } finally { setBusy(false); }
  };

  const form = (target: Editor['kind'], id: string) => {
    if (!editor || editor.kind !== target || editor.id !== id) return null;
    return (
      <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
        {editor.kind === 'payment-edit' ? (
          <>
            <Field label="المبلغ الصحيح" value={editor.amount} onChangeText={v => setEditor({ ...editor, amount: v })} keyboardType="decimal-pad" />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
              {methods.map(m => (
                <Pressable key={m.value} accessibilityRole="radio" accessibilityState={{ selected: editor.method === m.value }} onPress={() => setEditor({ ...editor, method: m.value })}
                  style={{ borderWidth: 1, borderColor: editor.method === m.value ? colors.brand : colors.border, borderRadius: 10, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                  <Text tone={editor.method === m.value ? 'brand' : 'ink'}>{m.label}</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
        {editor.kind === 'installment-edit' ? (
          <>
            <Field label="قيمة القسط" value={editor.amount} onChangeText={v => setEditor({ ...editor, amount: v })} keyboardType="decimal-pad" />
            <Field label="تاريخ الاستحقاق (YYYY-MM-DD)" value={editor.dueDate} onChangeText={v => setEditor({ ...editor, dueDate: v })} maxLength={10} />
          </>
        ) : null}
        {editor.kind === 'payment-void' ? <Notice tone="muted">سيُعاد مبلغ هذه الدفعة إلى الدين المستحق على العميل.</Notice> : null}
        <Field label="سبب التعديل (إلزامي)" value={editor.reason} onChangeText={v => setEditor({ ...editor, reason: v })} multiline maxLength={500} placeholder={REASON_HELP} />
        {error ? <Notice>{error}</Notice> : null}
        <PrimaryButton label="تأكيد" busy={busy} disabled={busy} onPress={() => void submit()} variant={editor.kind === 'payment-void' || editor.kind === 'installment-delete' ? 'danger' : 'primary'} />
        <PrimaryButton label="إلغاء" variant="secondary" disabled={busy} onPress={() => { setEditor(null); setError(''); }} />
      </View>
    );
  };

  return (
    <>
      {message ? <Notice tone="success">{message}</Notice> : null}
      {payments.length ? (
        <SectionCard>
          <Text tone="ink" strong size={16}>الدفعات المسجلة</Text>
          {payments.map(payment => (
            <View key={payment.id} style={{ paddingVertical: spacing.sm, gap: spacing.xs }}>
              <Text tone="ink" strong>{formatMoney(payment.amount, currency)}</Text>
              <Text tone="muted">{formatDate(payment.paidAt, 'dateTime')}{payment.method ? ` · ${domainLabel('paymentMethod', payment.method, 'وسيلة دفع أخرى')}` : ''}{payment.note ? ` · ${payment.note}` : ''}</Text>
              <View style={{ flexDirection: 'row', gap: spacing.xs }}>
                <View style={{ flex: 1 }}><PrimaryButton label="تعديل" size="sm" variant="secondary" disabled={busy} onPress={() => { setError(''); setEditor({ kind: 'payment-edit', id: payment.id, amount: String(Number(payment.amount)), method: (payment.method as SaleTransferMethod) ?? 'OTHER', reason: '' }); }} /></View>
                <View style={{ flex: 1 }}><PrimaryButton label="إلغاء الدفعة" size="sm" variant="danger" disabled={busy} onPress={() => { setError(''); setEditor({ kind: 'payment-void', id: payment.id, reason: '' }); }} /></View>
              </View>
              {form('payment-edit', payment.id)}
              {form('payment-void', payment.id)}
            </View>
          ))}
        </SectionCard>
      ) : null}
      {installments.length ? (
        <SectionCard>
          <Text tone="ink" strong size={16}>جدول الأقساط</Text>
          {installments.map(inst => {
            const paid = Number(inst.paidAmount ?? 0);
            return (
              <View key={inst.id} style={{ paddingVertical: spacing.sm, gap: spacing.xs }}>
                <Text tone="ink" strong>القسط {inst.installmentNo} · {formatMoney(inst.amount, currency)}</Text>
                <Text tone="muted">مدفوع {formatMoney(paid, currency)} · الاستحقاق {formatDate(inst.dueDate, 'date')} · {domainLabel('installment', inst.status, 'حالة محدثة')}</Text>
                <View style={{ flexDirection: 'row', gap: spacing.xs }}>
                  <View style={{ flex: 1 }}><PrimaryButton label="تعديل القسط" size="sm" variant="secondary" disabled={busy || inst.status === 'PAID'} onPress={() => { setError(''); setEditor({ kind: 'installment-edit', id: inst.id, amount: String(Number(inst.amount)), dueDate: String(inst.dueDate).slice(0, 10), reason: '' }); }} /></View>
                  <View style={{ flex: 1 }}><PrimaryButton label="حذف القسط" size="sm" variant="danger" disabled={busy || paid > 0} onPress={() => { setError(''); setEditor({ kind: 'installment-delete', id: inst.id, reason: '' }); }} /></View>
                </View>
                {paid > 0 ? <Text tone="muted" size={12}>لحذف قسط مدفوع جزئيًا، ألغِ دفعاته أولًا.</Text> : null}
                {form('installment-edit', inst.id)}
                {form('installment-delete', inst.id)}
              </View>
            );
          })}
        </SectionCard>
      ) : null}
      <SectionCard>
        <Text tone="ink" strong size={16}>سجل التعديلات</Text>
        <Text tone="muted" size={12}>كل تعديل أو إلغاء أو حذف يُسجَّل هنا مع السبب، ولا يمكن تغييره أو حذفه.</Text>
        {audit === null ? <PrimaryButton label="عرض السجل" variant="secondary" size="sm" busy={auditBusy} disabled={auditBusy} onPress={() => void loadAudit()} /> : null}
        {auditError ? <Notice>{auditError}</Notice> : null}
        {audit && audit.length === 0 ? <Text tone="muted">لا توجد تعديلات مسجلة على هذا البيع.</Text> : null}
        {audit?.map(entry => (
          <View key={entry.id} style={{ paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, gap: spacing.xs }}>
            <Text tone="ink" strong>{auditLabels[entry.action] ?? entry.action} · {formatDate(entry.createdAt, 'dateTime')}</Text>
            {describeChange(entry, currency) ? <Text tone="muted">{describeChange(entry, currency)}</Text> : null}
            {entry.reason ? <Text tone="muted">السبب: {entry.reason}</Text> : null}
          </View>
        ))}
      </SectionCard>
    </>
  );
}
