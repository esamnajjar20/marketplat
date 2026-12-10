import { Field, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';

type Details = { name: string; description: string; city: string; address: string; phone: string };
type Props = {
  title: string;
  details: Details;
  update: (key: keyof Details, value: string) => void;
  submitLabel: string;
  busy: boolean;
  onSubmit: () => void;
};

export function StoreDetailsForm({ title, details, update, submitLabel, busy, onSubmit }: Props) {
  return (
    <SectionCard>
      <SectionHeader title={title} subtitle="عرّف العملاء بالمتجر وأضف معلومات التواصل." />
      <Field label="اسم المتجر" value={details.name} onChangeText={(v) => update('name', v)} maxLength={100} placeholder="اسم المتجر" />
      <Field label="وصف المتجر" value={details.description} onChangeText={(v) => update('description', v)} maxLength={1000} multiline showCharacterCount placeholder="عرّف العملاء بمتجرك" />
      <Field label="المدينة" value={details.city} onChangeText={(v) => update('city', v)} maxLength={100} placeholder="المدينة" />
      <Field label="العنوان (اختياري)" value={details.address} onChangeText={(v) => update('address', v)} maxLength={200} placeholder="العنوان" />
      <Field label="رقم الهاتف" value={details.phone} onChangeText={(v) => update('phone', v)} maxLength={20} keyboardType="phone-pad" placeholder="رقم التواصل" />
      <PrimaryButton label={submitLabel} busy={busy} onPress={onSubmit} />
    </SectionCard>
  );
}
