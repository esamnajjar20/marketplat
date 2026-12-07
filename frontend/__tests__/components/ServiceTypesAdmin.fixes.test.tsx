/**
 * ServiceTypesAdmin: list rendering, create/edit validation, capability
 * toggles, activation toggle and dynamic field CRUD.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setupUser } from '@/test-support/user-event';
import { ServiceTypesAdmin } from '@/components/admin/ServiceTypesAdmin';
import { serviceTypesApi } from '@/api/service-types.api';
import { useServiceTypesForAdmin } from '@/hooks/queries/useServiceTypes';

vi.mock('@/api/service-types.api', () => ({
  serviceTypesApi: {
    create: vi.fn(),
    update: vi.fn(),
    createField: vi.fn(),
    updateField: vi.fn(),
    deleteField: vi.fn(),
  },
}));
vi.mock('@/hooks/queries/useServiceTypes', () => ({ useServiceTypesForAdmin: vi.fn() }));
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) },
}));

const field = {
  id: 'f1', serviceTypeId: 't1', key: 'brand', scope: 'LISTING', label: 'Brand', labelAr: 'الماركة',
  cardLabelAr: null, pageLabelAr: null, type: 'TEXT', required: true, showOnCard: false, showOnPage: true,
  options: null, sortOrder: 0, isActive: true,
};
const type = (over: Record<string, unknown> = {}) => ({
  id: 't1', slug: 'plumbing', name: 'Plumbing', nameAr: 'سباكة', icon: 'Wrench', sortOrder: 1, isActive: true,
  capabilities: { allowedPricingTypes: ['FIXED'], allowedLocations: ['REMOTE'], remote: true },
  fields: [field], _count: { categories: 3, listings: 7 }, ...over,
});

function setTypes(types: unknown[], isLoading = false) {
  vi.mocked(useServiceTypesForAdmin).mockReturnValue({ data: types, isLoading } as never);
}
function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ServiceTypesAdmin /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  setTypes([type()]);
  vi.mocked(serviceTypesApi.create).mockResolvedValue({} as never);
  vi.mocked(serviceTypesApi.update).mockResolvedValue({} as never);
  vi.mocked(serviceTypesApi.createField).mockResolvedValue({} as never);
  vi.mocked(serviceTypesApi.updateField).mockResolvedValue({} as never);
  vi.mocked(serviceTypesApi.deleteField).mockResolvedValue(undefined as never);
});

describe('ServiceTypesAdmin fixes', () => {
  it('lets the admin type the options list key by key', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /حقل ديناميكي/ }));
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'SELECT');
    const options = screen.getByPlaceholderText('الخيارات: value|labelAr, ...');
    await user.type(options, 'a|أ, b');
    expect(options).toHaveValue('a|أ, b');
    await user.type(screen.getByPlaceholderText('key'), 'k');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'ك');
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    await waitFor(() => expect(serviceTypesApi.createField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.createField).mock.calls[0][0].options).toEqual([
      { value: 'a', labelAr: 'أ' },
      { value: 'b', labelAr: 'b' },
    ]);
  });

  it('prefills the options text when editing a select field', async () => {
    setTypes([type({ fields: [{ ...field, type: 'SELECT', options: [{ value: 'x', labelAr: 'إكس' }] }] })]);
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'تعديل الماركة' }));
    expect(screen.getByPlaceholderText('الخيارات: value|labelAr, ...')).toHaveValue('x|إكس');
  });

  it('labels the field delete button as delete and asks before deleting', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'حذف الماركة' }));
    expect(serviceTypesApi.deleteField).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog')).toHaveTextContent('حذف الحقل "الماركة"؟');
  });

  it('deletes only after the confirmation', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'حذف الماركة' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(serviceTypesApi.deleteField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.deleteField).mock.calls[0][0]).toBe('f1');
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'حذف الماركة' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /إلغاء/ }));
    expect(serviceTypesApi.deleteField).not.toHaveBeenCalled();
  });
});
