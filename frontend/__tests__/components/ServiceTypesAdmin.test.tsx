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

describe('ServiceTypesAdmin list', () => {
  it('renders each type with slug, status, counts and its fields', () => {
    renderIt();
    expect(screen.getByText('سباكة')).toBeInTheDocument();
    expect(screen.getByText('plumbing')).toBeInTheDocument();
    expect(screen.getByText('نشط')).toBeInTheDocument();
    expect(screen.getByText(/3 فئة · 7 خدمة/)).toBeInTheDocument();
    expect(screen.getByText('الماركة')).toBeInTheDocument();
    expect(screen.getByText(/brand · TEXT · مطلوب/)).toBeInTheDocument();
  });

  it('shows "inactive" and the enable action for a disabled type', () => {
    setTypes([type({ isActive: false })]);
    renderIt();
    expect(screen.getByText('غير نشط')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تفعيل/ })).toBeInTheDocument();
  });

  it('falls back to zero counts when _count is missing', () => {
    setTypes([type({ _count: undefined })]);
    renderIt();
    expect(screen.getByText(/0 فئة · 0 خدمة/)).toBeInTheDocument();
  });

  it('hides the types while loading', () => {
    setTypes([type()], true);
    renderIt();
    expect(screen.queryByText('سباكة')).not.toBeInTheDocument();
  });

  it('renders an empty list without crashing', () => {
    setTypes([]);
    renderIt();
    expect(screen.getByRole('button', { name: /نوع خدمة جديد/ })).toBeInTheDocument();
  });
});

describe('ServiceTypesAdmin create', () => {
  it('opens an editor with default pricing and location capabilities checked', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /نوع خدمة جديد/ }));
    expect(screen.getByPlaceholderText('slug')).toHaveValue('');
    for (const name of ['FIXED', 'STARTING_FROM', 'NEGOTIABLE', 'AT_CUSTOMER', 'AT_PROVIDER', 'REMOTE']) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked();
    }
  });

  it('refuses to save an incomplete type', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /نوع خدمة جديد/ }));
    await user.type(screen.getByPlaceholderText('slug'), 'x');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(toastError).toHaveBeenCalledWith('أكمل بيانات النوع');
    expect(serviceTypesApi.create).not.toHaveBeenCalled();
  });

  it('refuses a whitespace-only slug', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /نوع خدمة جديد/ }));
    await user.type(screen.getByPlaceholderText('slug'), '   ');
    await user.type(screen.getByPlaceholderText('name'), 'N');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'ن');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(serviceTypesApi.create).not.toHaveBeenCalled();
  });

  it('creates a type with trimmed values and toggled capabilities', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /نوع خدمة جديد/ }));
    await user.type(screen.getByPlaceholderText('slug'), '  cleaning ');
    await user.type(screen.getByPlaceholderText('name'), ' Cleaning ');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), ' تنظيف ');
    await user.click(screen.getByRole('checkbox', { name: 'REMOTE' }));
    await user.click(screen.getByRole('checkbox', { name: 'المواعيد' }));
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    await waitFor(() => expect(serviceTypesApi.create).toHaveBeenCalled());
    const payload = vi.mocked(serviceTypesApi.create).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(payload).toMatchObject({ slug: 'cleaning', name: 'Cleaning', nameAr: 'تنظيف' });
    const caps = payload.capabilities as Record<string, unknown>;
    expect(caps.allowedLocations).toEqual(['AT_CUSTOMER', 'AT_PROVIDER']);
    expect(caps.appointments).toBe(true);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم إنشاء نوع الخدمة'));
  });

  it('closes the editor on cancel', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /نوع خدمة جديد/ }));
    await user.click(screen.getByRole('button', { name: /إلغاء/ }));
    expect(screen.queryByPlaceholderText('slug')).not.toBeInTheDocument();
  });
});

describe('ServiceTypesAdmin edit and toggle', () => {
  it('prefills the editor from the type and updates it by id', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /تعديل$/ }));
    expect(screen.getByPlaceholderText('slug')).toHaveValue('plumbing');
    const nameAr = screen.getByPlaceholderText('الاسم العربي');
    await user.clear(nameAr);
    await user.type(nameAr, 'سباكة منزلية');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    await waitFor(() => expect(serviceTypesApi.update).toHaveBeenCalled());
    const [id, payload] = vi.mocked(serviceTypesApi.update).mock.calls[0];
    expect(id).toBe('t1');
    expect(payload).toMatchObject({ slug: 'plumbing', nameAr: 'سباكة منزلية' });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تحديث نوع الخدمة'));
  });

  it('deactivates an active type', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /تعطيل$/ }));
    await waitFor(() => expect(serviceTypesApi.update).toHaveBeenCalledWith('t1', { isActive: false }));
  });

  it('activates an inactive type', async () => {
    setTypes([type({ isActive: false })]);
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /تفعيل$/ }));
    await waitFor(() => expect(serviceTypesApi.update).toHaveBeenCalledWith('t1', { isActive: true }));
  });
});

describe('ServiceTypesAdmin dynamic fields', () => {
  // Known bug, found by this suite: the options input re-formats its own value on
  // every keystroke (value|label pairs are re-joined), so typing 'a|أ, b' key by
  // key gives 'a|أb'. Pasting a full string works. Not fixed in this test PR.
  it.todo('lets the admin type the options list key by key');

  it('deletes a field through the row button', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'حذف الماركة' }));
    expect(serviceTypesApi.deleteField).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(serviceTypesApi.deleteField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.deleteField).mock.calls[0][0]).toBe('f1');
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم حذف الحقل'));
  });

  it('keeps the save button disabled until key and Arabic label are filled', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /حقل ديناميكي/ }));
    const save = screen.getByRole('button', { name: /حفظ الحقل/ });
    expect(save).toBeDisabled();
    await user.type(screen.getByPlaceholderText('key'), 'size');
    expect(save).toBeDisabled();
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'المقاس');
    expect(save).toBeEnabled();
  });

  it('adds a new field and closes the form', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /حقل ديناميكي/ }));
    await user.type(screen.getByPlaceholderText('key'), 'size');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'المقاس');
    await user.type(screen.getByPlaceholderText('English label'), 'Size');
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    await waitFor(() => expect(serviceTypesApi.createField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.createField).mock.calls[0][0]).toMatchObject({
      serviceTypeId: 't1', key: 'size', labelAr: 'المقاس', label: 'Size', type: 'TEXT', scope: 'LISTING',
    });
    await waitFor(() => expect(screen.queryByPlaceholderText('key')).not.toBeInTheDocument());
  });

  it('only enables the options input for select-like types and parses value|label pairs', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /حقل ديناميكي/ }));
    const options = screen.getByPlaceholderText('الخيارات: value|labelAr, ...');
    expect(options).toBeDisabled();
    const selects = screen.getAllByRole('combobox');
    await user.selectOptions(selects[0], 'SELECT');
    expect(options).toBeEnabled();
    await user.click(options);
    await user.paste('a|أ, b');
    await user.type(screen.getByPlaceholderText('key'), 'k');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'ك');
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    await waitFor(() => expect(serviceTypesApi.createField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.createField).mock.calls[0][0].options).toEqual([
      { value: 'a', labelAr: 'أ' },
      { value: 'b', labelAr: 'b' },
    ]);
  });

  it('turns on showOnCard when a card label is typed', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: /حقل ديناميكي/ }));
    await user.type(screen.getByPlaceholderText('اسم البطاقة'), 'ماركة');
    await user.type(screen.getByPlaceholderText('key'), 'k');
    await user.type(screen.getByPlaceholderText('الاسم العربي'), 'ك');
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    await waitFor(() => expect(serviceTypesApi.createField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.createField).mock.calls[0][0]).toMatchObject({ cardLabelAr: 'ماركة', showOnCard: true });
  });

  it('edits an existing field by id with its current values prefilled', async () => {
    const user = setupUser();
    renderIt();
    await user.click(screen.getByRole('button', { name: 'تعديل الماركة' }));
    expect(screen.getByPlaceholderText('key')).toHaveValue('brand');
    expect(within(document.body).getByRole('checkbox', { name: 'مطلوب' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    await waitFor(() => expect(serviceTypesApi.updateField).toHaveBeenCalled());
    expect(vi.mocked(serviceTypesApi.updateField).mock.calls[0][0]).toBe('f1');
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تحديث الحقل'));
  });

  it('toggles the field form closed on a second click', async () => {
    const user = setupUser();
    renderIt();
    const btn = screen.getByRole('button', { name: /حقل ديناميكي/ });
    await user.click(btn);
    expect(screen.getByPlaceholderText('key')).toBeInTheDocument();
    await user.click(btn);
    expect(screen.queryByPlaceholderText('key')).not.toBeInTheDocument();
  });
});
