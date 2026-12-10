import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const m = vi.hoisted(() => ({
  params: new URLSearchParams(),
  seed: null as unknown,
  mutate: vi.fn(),
  isPending: false,
  error: null as unknown,
  clearDraft: vi.fn(),
  clearAttachments: vi.fn(async () => undefined),
  getDraft: vi.fn(),
  setActive: vi.fn(),
  clearActive: vi.fn(),
  svc: { data: [{ id: 's1', nameAr: 'صيانة', children: [{ id: 's2', nameAr: 'كهرباء' }] }], isLoading: false },
  prod: { data: [{ id: 'p1', nameAr: 'أجهزة' }], isLoading: false },
  ads: { data: [{ id: 'a1', name: 'عقارات' }], isLoading: false },
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => m.params }));
vi.mock('@/hooks/mutations/useRequestMutations', () => ({
  useCreateRequest: () => ({ mutate: m.mutate, isPending: m.isPending, error: m.error }),
}));
vi.mock('@/hooks/queries/useServiceCategories', () => ({ useServiceCategories: () => m.svc }));
vi.mock('@/hooks/queries/useProductCategories', () => ({ useProductCategories: () => m.prod }));
vi.mock('@/hooks/queries/useCategories', () => ({ useCategories: () => m.ads }));
vi.mock('@/hooks/useFormDraft', () => ({
  useFormDraft: () => ({ clearDraft: m.clearDraft, lastSavedAt: null, isSaving: false, saveError: null }),
  readFormDraft: () => m.seed,
}));
vi.mock('@/hooks/useFormDraftAttachments', () => ({
  useFormDraftAttachments: () => ({
    attachmentError: null, isSavingAttachments: false, savedAttachmentCount: 0,
    clearAttachments: m.clearAttachments, retrySaveAttachments: vi.fn(),
  }),
}));
vi.mock('@/components/shared/forms/FormDraftStatus', () => ({ FormDraftStatus: () => null }));
vi.mock('@/components/shared/forms/PublishMutationErrorNotice', () => ({
  PublishMutationErrorNotice: ({ error }: { error: unknown }) => (error ? <p>publish-error</p> : null),
}));
vi.mock('@/components/shared/forms/ImageUpload', () => ({ ImageUpload: () => <div data-testid="upload" /> }));
vi.mock('@/lib/offlineAdDrafts', () => ({ getAdDraft: m.getDraft }));
vi.mock('@/lib/offlineDraftResume', () => ({
  setActiveOfflineDraftId: m.setActive,
  clearActiveOfflineDraftId: m.clearActive,
}));

import { CreateRequestForm } from '@/components/requests/CreateRequestForm';

async function pickCategory(user: ReturnType<typeof userEvent.setup>, value = 's1') {
  await user.selectOptions(document.getElementById('req-cat') as HTMLSelectElement, value);
}
async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(document.getElementById('req-title') as HTMLInputElement, 'سباك لإصلاح تسريب');
  await user.type(document.getElementById('req-desc') as HTMLTextAreaElement, 'أحتاج سباكًا لإصلاح تسريب في المطبخ');
}

describe('StepIndicator mobile caption', () => {
  it('names the current step and position for small screens', () => {
    render(<CreateRequestForm />);
    expect(screen.getByText(/الخطوة 1 من 4: النوع والفئة/)).toBeInTheDocument();
  });
});

describe('CreateRequestForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.params = new URLSearchParams(); m.seed = null; m.isPending = false; m.error = null;
    m.svc.isLoading = false;
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('starts on step 1 and requires a category', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    expect(m.clearActive).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('اختر الفئة للمتابعة.');
    expect(document.activeElement?.id).toBe('req-cat');
  });

  it('changing type resets the category and swaps options', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    expect(screen.getByRole('option', { name: '— كهرباء' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /منتج/ }));
    expect((document.getElementById('req-cat') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('option', { name: 'أجهزة' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /إيجار/ }));
    expect(screen.getByRole('option', { name: 'عقارات' })).toBeInTheDocument();
  });

  it('shows a loading option while categories load', () => {
    m.svc.isLoading = true;
    render(<CreateRequestForm />);
    expect(screen.getByRole('option', { name: 'جاري تحميل الفئات…' })).toBeInTheDocument();
    expect(document.getElementById('req-cat')).toBeDisabled();
  });

  it('validates the details step', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('العنوان يجب أن يكون 5 أحرف على الأقل.');
    await user.type(document.getElementById('req-title') as HTMLInputElement, 'عنوان صالح');
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('التفاصيل يجب أن تكون 10 أحرف على الأقل.');
  });

  it('validates the budget step', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await fillDetails(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await user.type(document.getElementById('req-bmin') as HTMLInputElement, '500');
    await user.type(document.getElementById('req-bmax') as HTMLInputElement, '100');
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('الحد الأدنى للميزانية أكبر من الحد الأقصى.');
  });

  it('goes back a step and clears the error', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await user.click(screen.getByRole('button', { name: /السابق/ }));
    expect(document.getElementById('req-cat')).toBeInTheDocument();
  });

  it('completes the wizard and publishes with the trimmed values', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await fillDetails(user);
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await user.type(document.getElementById('req-bmin') as HTMLInputElement, '50');
    await user.type(document.getElementById('req-bmax') as HTMLInputElement, '150');
    await user.selectOptions(document.getElementById('req-exp') as HTMLSelectElement, '14');
    await user.click(screen.getByRole('button', { name: /التالي/ }));
    await user.click(screen.getByRole('button', { name: 'نشر الطلب' }));
    expect(m.mutate).toHaveBeenCalledTimes(1);
    const [payload, opts] = m.mutate.mock.calls[0];
    expect(payload).toMatchObject({ type: 'SERVICE', categoryId: 's1', budgetMin: 50, budgetMax: 150, expiresInDays: 14 });
    opts.onSuccess();
    expect(m.clearDraft).toHaveBeenCalled();
    expect(m.clearAttachments).toHaveBeenCalled();
    opts.onSettled();
  });

  it('shows publish errors from the mutation', async () => {
    m.error = new Error('x');
    render(<CreateRequestForm />);
    expect(screen.getByText('publish-error')).toBeInTheDocument();
  });

  it('restores the step from a saved draft seed', () => {
    m.seed = { type: 'PRODUCT', categoryId: 'p1', title: 'عنوان طويل', description: 'وصف طويل بما يكفي', city: '', budgetMin: '', budgetMax: '', step: 4 };
    render(<CreateRequestForm />);
    expect(screen.getByRole('button', { name: 'نشر الطلب' })).toBeInTheDocument();
  });

  it('infers step 3 when category and details are complete without a saved step', () => {
    m.seed = { type: 'SERVICE', categoryId: 's1', title: 'عنوان طويل', description: 'وصف طويل بما يكفي' };
    render(<CreateRequestForm />);
    expect(document.getElementById('req-bmin')).toBeInTheDocument();
  });

  it('infers step 2 when only the category is set', () => {
    m.seed = { type: 'SERVICE', categoryId: 's1' };
    render(<CreateRequestForm />);
    expect(document.getElementById('req-title')).toBeInTheDocument();
  });

  it('restores an offline draft by id', async () => {
    m.params = new URLSearchParams('draftId=d1');
    m.getDraft.mockResolvedValue({
      id: 'd1', kind: 'open-request',
      payload: { type: 'RENTAL', categoryId: 'a1', title: 'شقة للإيجار', description: 'شقة من غرفتين', city: 'غزة', budgetMin: 100, budgetMax: 300, expiresInDays: 30, step: 3 },
    });
    render(<CreateRequestForm />);
    expect(screen.getByText('جاري استعادة المسودة…')).toBeInTheDocument();
    await waitFor(() => expect(document.getElementById('req-bmin')).toBeInTheDocument());
    expect((document.getElementById('req-bmin') as HTMLInputElement).value).toBe('100');
    expect(m.setActive).toHaveBeenCalledWith('d1');
  });

  it('survives a failed draft restore', async () => {
    m.params = new URLSearchParams('draftId=d2');
    m.getDraft.mockRejectedValue(new Error('idb'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<CreateRequestForm />);
    await waitFor(() => expect(screen.queryByText('جاري استعادة المسودة…')).not.toBeInTheDocument());
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('Enter on an early step advances instead of publishing', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    const form = document.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => expect(document.getElementById('req-title')).toBeInTheDocument());
    expect(m.mutate).not.toHaveBeenCalled();
  });

  it('renders the preview with the chosen category', async () => {
    const user = userEvent.setup();
    render(<CreateRequestForm />);
    await pickCategory(user);
    expect(screen.getByLabelText('معاينة الطلب')).toBeInTheDocument();
    expect(within(screen.getByLabelText('معاينة الطلب')).getAllByText(/صيانة/).length).toBeGreaterThan(0);
  });
});
