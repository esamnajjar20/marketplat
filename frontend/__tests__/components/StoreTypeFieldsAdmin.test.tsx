/**
 * StoreTypeFieldsAdmin: counters, create payload, edit payload, SELECT option parsing, toggle.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { StoreTypeFieldsAdmin } from '@/components/admin/StoreTypeFieldsAdmin';
import { useAdminStoreTypeFields } from '@/hooks/queries/useAdmin';
import { useAdminCreateStoreTypeField, useAdminUpdateStoreTypeField } from '@/hooks/mutations/useAdminMutations';

vi.mock('@/hooks/queries/useAdmin', () => ({ useAdminStoreTypeFields: vi.fn() }));
vi.mock('@/hooks/mutations/useAdminMutations', () => ({
  useAdminCreateStoreTypeField: vi.fn(),
  useAdminUpdateStoreTypeField: vi.fn(),
}));

const createMutate = vi.fn();
const updateMutate = vi.fn();
const field = (over: Record<string, unknown> = {}) => ({
  id: 'f1', key: 'prep_time', scope: 'STORE', labelAr: 'وقت التحضير', type: 'TEXT', required: false, isActive: true,
  showOnCard: false, showOnPage: true, sortOrder: 0, ...over,
});
const setFields = (data: unknown[]) => vi.mocked(useAdminStoreTypeFields).mockReturnValue({ data } as never);

beforeEach(() => {
  vi.clearAllMocks();
  setFields([]);
  vi.mocked(useAdminCreateStoreTypeField).mockReturnValue({ mutate: createMutate, isPending: false } as never);
  vi.mocked(useAdminUpdateStoreTypeField).mockReturnValue({ mutate: updateMutate, isPending: false } as never);
});

describe('StoreTypeFieldsAdmin', () => {
  it('shows the empty message and zero counters', () => {
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    expect(screen.getByText('لا توجد حقول ديناميكية لهذا النوع بعد.')).toBeInTheDocument();
    expect(screen.getByText('المتجر 0/20')).toBeInTheDocument();
    expect(screen.getByText('المنتج 0/20')).toBeInTheDocument();
  });

  it('counts store and product fields separately', () => {
    setFields([field(), field({ id: 'f2', key: 'a' }), field({ id: 'f3', key: 'b', scope: 'PRODUCT' }), field({ id: 'f4', key: 'c', scope: undefined })]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    expect(screen.getByText('المتجر 3/20')).toBeInTheDocument();
    expect(screen.getByText('المنتج 1/20')).toBeInTheDocument();
  });

  it('renders field badges', () => {
    setFields([field({ required: true, showOnCard: true, scope: 'PRODUCT' })]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    expect(screen.getByText('prep_time')).toBeInTheDocument();
    expect(screen.getByText('منتج')).toBeInTheDocument();
    expect(screen.getByText('بطاقة')).toBeInTheDocument();
    expect(screen.getByText('صفحة')).toBeInTheDocument();
    expect(screen.getByText('مطلوب')).toBeInTheDocument();
  });

  it('disables add when both scopes are full', () => {
    setFields([
      ...Array.from({ length: 20 }, (_, i) => field({ id: `s${i}`, key: `s${i}` })),
      ...Array.from({ length: 20 }, (_, i) => field({ id: `p${i}`, key: `p${i}`, scope: 'PRODUCT' })),
    ]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    expect(screen.getByRole('button', { name: /حقل/ })).toBeDisabled();
  });

  it('keeps save disabled until key and label are filled, then creates', async () => {
    const user = setupUser();
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /حقل/ }));
    const save = screen.getByRole('button', { name: /حفظ الحقل/ });
    expect(save).toBeDisabled();
    await user.type(screen.getByPlaceholderText(/المفتاح/), ' prep_time ');
    await user.type(screen.getByPlaceholderText('الاسم الأساسي'), ' وقت ');
    expect(save).toBeEnabled();
    await user.click(screen.getByLabelText('مطلوب'));
    await user.click(screen.getByLabelText('يظهر في البطاقة'));
    await user.click(save);
    expect(createMutate).toHaveBeenCalledTimes(1);
    const arg = createMutate.mock.calls[0][0];
    expect(arg.storeTypeId).toBe('t1');
    expect(arg.payload).toMatchObject({
      key: 'prep_time', scope: 'STORE', labelAr: 'وقت', cardLabelAr: null, pageLabelAr: 'وقت',
      showOnCard: true, showOnPage: true, type: 'TEXT', required: true, options: null, sortOrder: 0,
    });
  });

  it('resets and closes the form after a successful create', async () => {
    const user = setupUser();
    createMutate.mockImplementation((_a, opts) => opts.onSuccess());
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /حقل/ }));
    await user.type(screen.getByPlaceholderText(/المفتاح/), 'k');
    await user.type(screen.getByPlaceholderText('الاسم الأساسي'), 'ل');
    await user.click(screen.getByRole('button', { name: /حفظ الحقل/ }));
    expect(screen.queryByPlaceholderText(/المفتاح/)).not.toBeInTheDocument();
  });

  it('edits a field: key locked, payload has no key, form closes on success', async () => {
    const user = setupUser();
    updateMutate.mockImplementation((_a, opts) => opts?.onSuccess?.());
    setFields([field()]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    expect(screen.getByPlaceholderText(/المفتاح/)).toBeDisabled();
    expect(screen.getByPlaceholderText('الاسم الأساسي')).toHaveValue('وقت التحضير');
    await user.clear(screen.getByPlaceholderText('الاسم الأساسي'));
    await user.type(screen.getByPlaceholderText('الاسم الأساسي'), 'جديد');
    await user.click(screen.getByRole('button', { name: /حفظ التعديل/ }));
    const arg = updateMutate.mock.calls[0][0];
    expect(arg).toMatchObject({ storeTypeId: 't1', fieldId: 'f1' });
    expect(arg.payload.labelAr).toBe('جديد');
    expect(arg.payload).not.toHaveProperty('key');
    expect(screen.queryByPlaceholderText(/المفتاح/)).not.toBeInTheDocument();
  });

  it('parses SELECT options from lines when saving an edit', async () => {
    const user = setupUser();
    setFields([field({ type: 'SELECT', options: [{ value: 'red', labelAr: 'أحمر' }, { value: 'blue', labelAr: 'أزرق' }] })]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /تعديل/ }));
    const box = screen.getByPlaceholderText(/value\|/);
    expect(box).toHaveValue('red|أحمر\nblue|أزرق');
    await user.clear(box);
    await user.type(box, 'Dark Green|أخضر غامق{enter}plain{enter}{enter}a|b|c');
    await user.click(screen.getByRole('button', { name: /حفظ التعديل/ }));
    expect(updateMutate.mock.calls[0][0].payload.options).toEqual([
      { value: 'dark_green', labelAr: 'أخضر غامق' },
      { value: 'plain', labelAr: 'plain' },
      { value: 'a', labelAr: 'b|c' },
    ]);
  });

  it('shows the active toggle label and flips isActive', async () => {
    const user = setupUser();
    setFields([field({ isActive: false })]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /تفعيل/ }));
    expect(updateMutate).toHaveBeenCalledWith({ storeTypeId: 't1', fieldId: 'f1', payload: { isActive: true } });
  });

  it('disables the toggle while an update is pending', () => {
    vi.mocked(useAdminUpdateStoreTypeField).mockReturnValue({ mutate: updateMutate, isPending: true } as never);
    setFields([field()]);
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    expect(screen.getByRole('button', { name: /تعطيل/ })).toBeDisabled();
  });

  it('does not save with a blank key after trimming', async () => {
    const user = setupUser();
    render(<StoreTypeFieldsAdmin storeTypeId="t1" />);
    await user.click(screen.getByRole('button', { name: /حقل/ }));
    await user.type(screen.getByPlaceholderText(/المفتاح/), '   ');
    await user.type(screen.getByPlaceholderText('الاسم الأساسي'), 'x');
    expect(screen.getByRole('button', { name: /حفظ الحقل/ })).toBeDisabled();
  });
});
