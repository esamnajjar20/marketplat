/**
 * StoreTypesAdmin: list, create/edit payloads, number coercion for the free
 * product limit, slug lock on edit, activation toggle.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { DEFAULT_STORE_TYPE_PRESENTATION } from '@/types/store.types';
import { StoreTypesAdmin } from '@/components/admin/StoreTypesAdmin';
import { useAdminStoreTypes } from '@/hooks/queries/useAdmin';
import {
  useAdminCreateStoreType,
  useAdminUpdateStoreTypeDefinition,
  useAdminUpdateStoreTypeStatus,
} from '@/hooks/mutations/useAdminMutations';

vi.mock('@/hooks/queries/useAdmin', () => ({ useAdminStoreTypes: vi.fn() }));
vi.mock('@/hooks/mutations/useAdminMutations', () => ({
  useAdminCreateStoreType: vi.fn(),
  useAdminUpdateStoreTypeDefinition: vi.fn(),
  useAdminUpdateStoreTypeStatus: vi.fn(),
}));
vi.mock('@/components/admin/StoreTypeFieldsAdmin', () => ({
  StoreTypeFieldsAdmin: ({ storeTypeId }: { storeTypeId: string }) => <div data-testid="fields">{storeTypeId}</div>,
}));

const createMutate = vi.fn();
const updateMutate = vi.fn();
const statusMutate = vi.fn();

const storeType = (over: Record<string, unknown> = {}) => ({
  id: 'st1', slug: 'fashion', nameAr: 'أزياء', icon: 'Shirt', isActive: true, freeProductLimit: 10, sortOrder: 2,
  labels: { products: 'القطع', product: 'قطعة', addProduct: 'أضف قطعة', categories: 'الأقسام' },
  presentation: structuredClone(DEFAULT_STORE_TYPE_PRESENTATION), ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useAdminStoreTypes).mockReturnValue({ data: [storeType()], isLoading: false } as never);
  vi.mocked(useAdminCreateStoreType).mockReturnValue({ mutate: createMutate, isPending: false } as never);
  vi.mocked(useAdminUpdateStoreTypeDefinition).mockReturnValue({ mutate: updateMutate, isPending: false } as never);
  vi.mocked(useAdminUpdateStoreTypeStatus).mockReturnValue({ mutate: statusMutate, isPending: false } as never);
});

describe('StoreTypesAdmin list', () => {
  it('renders the type summary, labels and the fields editor', () => {
    render(<StoreTypesAdmin />);
    expect(screen.getByText('أزياء')).toBeInTheDocument();
    expect(screen.getByText('fashion')).toBeInTheDocument();
    expect(screen.getByText('نشط')).toBeInTheDocument();
    expect(screen.getByText('أيقونة: Shirt')).toBeInTheDocument();
    expect(screen.getByText('الحد المجاني: 10')).toBeInTheDocument();
    expect(screen.getByText('الجمع: القطع')).toBeInTheDocument();
    expect(screen.getByText('المفرد: قطعة')).toBeInTheDocument();
    expect(screen.getByText('زر الإضافة: أضف قطعة')).toBeInTheDocument();
    expect(screen.getByText('الفئات: الأقسام')).toBeInTheDocument();
    // Fields editor is lazy: not mounted (no per-row request) until opened.
    expect(screen.queryByTestId('fields')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'عرض الحقول المخصصة' }));
    expect(screen.getByTestId('fields')).toHaveTextContent('st1');
  });

  it('shows "no limit" when freeProductLimit is null and the inactive badge', () => {
    vi.mocked(useAdminStoreTypes).mockReturnValue({ data: [storeType({ freeProductLimit: null, isActive: false })], isLoading: false } as never);
    render(<StoreTypesAdmin />);
    expect(screen.getByText('الحد المجاني: بدون حد')).toBeInTheDocument();
    expect(screen.getByText('غير نشط')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تفعيل/ })).toBeInTheDocument();
  });

  it('hides the list while loading', () => {
    vi.mocked(useAdminStoreTypes).mockReturnValue({ data: [], isLoading: true } as never);
    render(<StoreTypesAdmin />);
    expect(screen.queryByText('أزياء')).not.toBeInTheDocument();
  });

  it('toggles activation with the inverted flag', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعطيل/ }));
    expect(statusMutate).toHaveBeenCalledWith({ id: 'st1', isActive: false });
  });

  it('disables the toggle while a status update is pending', () => {
    vi.mocked(useAdminUpdateStoreTypeStatus).mockReturnValue({ mutate: statusMutate, isPending: true } as never);
    render(<StoreTypesAdmin />);
    expect(screen.getByRole('button', { name: /تعطيل/ })).toBeDisabled();
  });
});

describe('StoreTypesAdmin create', () => {
  it('opens a blank editor with default labels and an enabled slug', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    expect(screen.getByLabelText('Slug')).toBeEnabled();
    expect(screen.getByLabelText('Slug')).toHaveValue('');
    expect(screen.getByLabelText('الجمع')).toHaveValue('المنتجات');
    expect(screen.getByLabelText('الحد المجاني')).toHaveValue(20);
  });

  it('does not submit without an Arabic name', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('does not submit when the icon is cleared', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.type(screen.getByLabelText('الاسم العربي'), 'مطاعم');
    await user.clear(screen.getByLabelText('الأيقونة'));
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('submits trimmed values with numeric coercion', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.type(screen.getByLabelText('Slug'), ' food ');
    await user.type(screen.getByLabelText('الاسم العربي'), ' مطاعم ');
    await user.clear(screen.getByLabelText('الحد المجاني'));
    await user.type(screen.getByLabelText('الحد المجاني'), '5');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(createMutate).toHaveBeenCalledTimes(1);
    expect(createMutate.mock.calls[0][0]).toMatchObject({ slug: 'food', nameAr: 'مطاعم', icon: 'Store', freeProductLimit: 5, sortOrder: 0 });
  });

  it('sends a null limit when the field is emptied (no limit)', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.type(screen.getByLabelText('الاسم العربي'), 'مطاعم');
    await user.clear(screen.getByLabelText('الحد المجاني'));
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(createMutate.mock.calls[0][0].freeProductLimit).toBeNull();
  });

  it('closes the editor after a successful create via the onSuccess callback', async () => {
    const user = setupUser();
    createMutate.mockImplementation((_p, opts) => opts?.onSuccess?.());
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.type(screen.getByLabelText('الاسم العربي'), 'مطاعم');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(screen.queryByLabelText('Slug')).not.toBeInTheDocument();
  });

  it('cancel closes the editor without calling the API', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    await user.click(screen.getByRole('button', { name: /إلغاء/ }));
    expect(screen.queryByLabelText('Slug')).not.toBeInTheDocument();
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('disables save and cancel while the create call is pending', async () => {
    vi.mocked(useAdminCreateStoreType).mockReturnValue({ mutate: createMutate, isPending: true } as never);
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /نوع جديد/ }));
    expect(screen.getByRole('button', { name: /حفظ/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /إلغاء/ })).toBeDisabled();
  });
});

describe('StoreTypesAdmin edit', () => {
  it('prefills the editor and locks the slug', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    expect(screen.getByLabelText('Slug')).toBeDisabled();
    expect(screen.getByLabelText('Slug')).toHaveValue('fashion');
    expect(screen.getByLabelText('الاسم العربي')).toHaveValue('أزياء');
    expect(screen.getByLabelText('الحد المجاني')).toHaveValue(10);
  });

  it('updates by id with changed labels and does not send the slug', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    const plural = screen.getByLabelText('الجمع');
    await user.clear(plural);
    await user.type(plural, 'الملابس');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    const arg = updateMutate.mock.calls[0][0];
    expect(arg.id).toBe('st1');
    expect(arg.payload.labels.products).toBe('الملابس');
    expect(arg.payload).not.toHaveProperty('slug');
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('never lets the free limit go below zero', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    const limit = screen.getByLabelText('الحد المجاني');
    await user.clear(limit);
    await user.type(limit, '-5');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(updateMutate.mock.calls[0][0].payload.freeProductLimit).toBe(0);
  });

  it('does not update with an empty Arabic name', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    await user.clear(screen.getByLabelText('الاسم العربي'));
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it('edits the card presentation text', async () => {
    const user = setupUser();
    render(<StoreTypesAdmin />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    const title = screen.getByLabelText('عنوان البطاقة');
    await user.clear(title);
    await user.type(title, 'عنوان');
    await user.click(screen.getByRole('button', { name: /حفظ/ }));
    expect(updateMutate.mock.calls[0][0].payload.presentation.card.title).toBe('عنوان');
  });
});
