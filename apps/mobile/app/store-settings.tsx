import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { EmptyState, ErrorState, LoadingState, Notice, PageShell, PrimaryButton } from '@/components/ui';
import { StoreIdentity } from '@/components/my-store/StoreIdentity';
import { StoreDetailsForm } from '@/components/my-store/StoreDetailsForm';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchManagedStoreSettings, updateManagedStoreSettings } from '@/features/commerce/store-management.api';
import type { StoreSummary } from '@/features/commerce/commerce.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { showToast } from '@/lib/toast';

export default function ManagedStoreSettingsScreen() {
  const params = useLocalSearchParams<{ storeId?: string | string[] }>();
  const storeId = Array.isArray(params.storeId) ? params.storeId[0] : params.storeId;
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const resource = useAsyncResource<StoreSummary | null>(
    async () => {
      const token = getAccessToken();
      if (!token || !storeId) return null;
      const store = await fetchManagedStoreSettings(storeId, token);
      setName(store.name ?? '');
      setDescription(store.description ?? '');
      setCity(store.city ?? '');
      setAddress(store.address ?? '');
      setPhone(store.phone ?? '');
      return store;
    },
    {
      key: `${user?.id ?? ''}|${storeId ?? ''}`,
      manual: !accessToken || !storeId,
      tag: 'managed-store-settings',
      mapError: (error) => error instanceof Error ? error.message : 'تعذر تحميل إعدادات المتجر.',
    },
  );

  const save = async () => {
    const token = getAccessToken();
    if (!token) return router.push('/login');
    if (!storeId) return;
    const fieldError = name.trim().length < 2 ? 'اسم المتجر حرفان على الأقل.'
      : description.trim().length < 10 || description.trim().length > 1000 ? 'الوصف يجب أن يكون من 10 إلى 1000 حرف.'
      : !city.trim() ? 'المدينة مطلوبة.'
      : phone.trim().length < 7 || phone.trim().length > 20 ? 'رقم الهاتف من 7 إلى 20 خانة.'
      : '';
    if (fieldError) {
      showToast('تحقق من البيانات', fieldError, 'info');
      return;
    }
    setBusy(true);
    try {
      const updated = await updateManagedStoreSettings(storeId, {
        name: name.trim(), description: description.trim(), city: city.trim(),
        address: address.trim(), phone: phone.trim(),
      }, token, csrfToken);
      resource.setData(updated);
      showToast('تم الحفظ', 'تم تحديث إعدادات المتجر.', 'success');
    } catch (error) {
      showToast('تعذر الحفظ', error instanceof Error ? error.message : 'حاول مرة أخرى.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const details = { name, description, city, address, phone };
  const setters = { name: setName, description: setDescription, city: setCity, address: setAddress, phone: setPhone };

  return (
    <PageShell title="إعدادات المتجر">
      {isRestoring ? (
        <LoadingState message="جارٍ التحقق من الحساب…" />
      ) : !accessToken ? (
        <EmptyState title="سجّل الدخول لإدارة إعدادات المتجر" actionLabel="تسجيل الدخول" onAction={() => router.push('/login')} />
      ) : !storeId ? (
        <EmptyState title="لم يتم تحديد المتجر" description="افتح إعدادات المتجر من قائمة المتاجر التي تعمل بها." />
      ) : resource.loading ? (
        <LoadingState message="جارٍ تحميل الإعدادات…" />
      ) : resource.error ? (
        <ErrorState title="تعذّر تحميل إعدادات المتجر" description={resource.error} onAction={() => void resource.reload()} />
      ) : resource.data ? (
        <>
          <StoreIdentity store={resource.data} />
          <Notice tone="muted">يمكن للمالك والمدير تعديل البيانات الأساسية. تغيير نوع المتجر وخصائصه الأساسية يظل من صلاحيات المالك.</Notice>
          <StoreDetailsForm title="بيانات المتجر" details={details} update={(key, value) => setters[key](value)} submitLabel="حفظ الإعدادات" busy={busy} onSubmit={() => void save()} />
        </>
      ) : (
        <PrimaryButton label="العودة إلى المتاجر التي أعمل بها" variant="secondary" onPress={() => pushOnce('/my-stores')} />
      )}
    </PageShell>
  );
}
