/**
 * AdminFeatureFlags: SUPER_ADMIN gate, load, create-name validation,
 * rollout validation, toggle and error mapping.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setupUser } from '@/test-support/user-event';
import { AdminFeatureFlags } from '@/components/admin/AdminFeatureFlags';

const mockFetch = vi.fn();
vi.mock('@/lib/adminRouteFetch', () => ({
  adminRouteFetch: (...args: unknown[]) => mockFetch(...args),
}));

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) },
}));

let mockRole: string | undefined = 'SUPER_ADMIN';
vi.mock('@/store/auth.store', () => ({
  selectUser: (s: { user: unknown }) => s.user,
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ user: mockRole ? { role: mockRole } : null, accessToken: 'tok' }),
}));

vi.mock('@/components/admin/AdminPageShell', () => ({
  AdminPageShell: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));

const respond = (body: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
});

const flagA = { name: 'PUBLIC_ALPHA', enabled: false, rolloutPercent: 100, updatedAt: 1700000000 };
const flagB = { name: 'INTERNAL_BETA', enabled: true, rolloutPercent: 50, updatedAt: 0 };

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminFeatureFlags />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRole = 'SUPER_ADMIN';
  mockFetch.mockResolvedValue(respond({ ok: true, flags: [flagA, flagB], audit: [] }));
});

describe('AdminFeatureFlags', () => {
  it('renders nothing for non super-admins and does not fetch', () => {
    mockRole = 'ADMIN';
    const { container } = renderIt();
    expect(container).toBeEmptyDOMElement();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('renders nothing when signed out', () => {
    mockRole = undefined;
    const { container } = renderIt();
    expect(container).toBeEmptyDOMElement();
  });

  it('loads flags with a bearer token and lists them with their kind badge', async () => {
    renderIt();
    expect(await screen.findByText('PUBLIC_ALPHA')).toBeInTheDocument();
    expect(screen.getByText('INTERNAL_BETA')).toBeInTheDocument();
    expect(screen.getByText('عام للعميل')).toBeInTheDocument();
    expect(screen.getByText('داخلي')).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/admin/feature-flags',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ authorization: 'Bearer tok' }),
      }),
    );
  });

  it('counts public flags in the summary', async () => {
    renderIt();
    expect(await screen.findByText(/2 مفتاحاً، منها 1 مفاتيح عامة/)).toBeInTheDocument();
  });

  it('shows "never updated" when updatedAt is 0', async () => {
    renderIt();
    await screen.findByText('INTERNAL_BETA');
    expect(screen.getByText(/لم يتم التحديث بعد/)).toBeInTheDocument();
  });

  it('shows the empty states when nothing is stored', async () => {
    mockFetch.mockResolvedValue(respond({ ok: true, flags: [], audit: [] }));
    renderIt();
    expect(await screen.findByText('لا توجد مفاتيح محفوظة بعد.')).toBeInTheDocument();
    expect(screen.getByText('لا توجد تغييرات مسجّلة بعد.')).toBeInTheDocument();
  });

  it.each([
    ['SUPER_ADMIN_REQUIRED', 'إدارة الخصائص متاحة للمدير الأعلى فقط.'],
    ['D1_NOT_CONFIGURED', 'قاعدة D1 غير مربوطة بـ API Worker.'],
    ['CSRF_REJECTED', 'تم رفض الطلب لأسباب أمنية. أعد تحميل الصفحة وحاول مجدداً.'],
    ['FEATURE_FLAGS_STORAGE_ERROR', 'تعذّر الوصول إلى تخزين الخصائص في D1.'],
    ['SOMETHING_ELSE', 'تعذّر تنفيذ العملية. تحقق من الاتصال والإعدادات ثم أعد المحاولة.'],
  ])('maps load error %s to a readable Arabic toast', async (code, message) => {
    mockFetch.mockResolvedValue(respond({ ok: false, error: code }, false, 403));
    renderIt();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
  });

  it('falls back to the HTTP status code when the body is not JSON', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error('x'); } });
    renderIt();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });

  it('rejects a new flag name that does not start with PUBLIC_', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    const input = screen.getByLabelText('اسم المفتاح العام');
    await user.clear(input);
    await user.type(input, 'secret_thing');
    await user.click(screen.getByRole('button', { name: /إضافة مفتاح معطّل/ }));
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('PUBLIC_'));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a duplicate flag name', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    const input = screen.getByLabelText('اسم المفتاح العام');
    await user.clear(input);
    await user.type(input, 'public alpha');
    await user.click(screen.getByRole('button', { name: /إضافة مفتاح معطّل/ }));
    expect(toastError).toHaveBeenCalledWith('هذه الخاصية موجودة بالفعل.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('creates a disabled flag with a normalised name and resets the input', async () => {
    const user = setupUser();
    const created = { name: 'PUBLIC_NEW_ONE', enabled: false, rolloutPercent: 100, updatedAt: 1700000100 };
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    mockFetch.mockResolvedValueOnce(respond({ ok: true, flag: created, audit: [] }));
    const input = screen.getByLabelText('اسم المفتاح العام');
    await user.clear(input);
    await user.type(input, 'public-new one');
    await user.click(screen.getByRole('button', { name: /إضافة مفتاح معطّل/ }));
    await screen.findByText('PUBLIC_NEW_ONE');
    const putCall = mockFetch.mock.calls.find((c) => (c[1] as { method: string }).method === 'PUT');
    expect(putCall?.[1]).toMatchObject({ body: { name: 'PUBLIC_NEW_ONE', enabled: false, rolloutPercent: 100 } });
    expect(toastSuccess).toHaveBeenCalledWith('تم إيقاف الخاصية');
    expect(input).toHaveValue('PUBLIC_');
  });

  it('toggles an enabled flag off', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('INTERNAL_BETA');
    mockFetch.mockResolvedValueOnce(
      respond({ ok: true, flag: { ...flagB, enabled: false }, audit: [] }),
    );
    await user.click(screen.getByRole('button', { name: /مفعّلة — إيقاف/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم إيقاف الخاصية'));
    const putCall = mockFetch.mock.calls.find((c) => (c[1] as { method: string }).method === 'PUT');
    expect(putCall?.[1]).toMatchObject({ body: { name: 'INTERNAL_BETA', enabled: false, rolloutPercent: 50 } });
  });

  it('toggles a disabled flag on', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    mockFetch.mockResolvedValueOnce(
      respond({ ok: true, flag: { ...flagA, enabled: true }, audit: [] }),
    );
    await user.click(screen.getByRole('button', { name: /معطّلة — تفعيل/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تفعيل الخاصية'));
  });

  it('shows an error toast when saving fails', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('INTERNAL_BETA');
    mockFetch.mockResolvedValueOnce(respond({ ok: false, error: 'FORBIDDEN' }, false, 403));
    await user.click(screen.getByRole('button', { name: /مفعّلة — إيقاف/ }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(expect.stringContaining('رفض API Worker')),
    );
  });

  it.each(['150', '-1', '2.5', ''])('rejects rollout value "%s"', async (value) => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    const input = screen.getByLabelText('نسبة توزيع PUBLIC_ALPHA');
    await user.clear(input);
    if (value) await user.type(input, value);
    const buttons = screen.getAllByRole('button', { name: 'حفظ النسبة' });
    await user.click(buttons[0]);
    expect(toastError).toHaveBeenCalledWith('نسبة التوزيع يجب أن تكون عددًا صحيحًا بين 0 و100.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('saves a valid rollout percent and keeps the enabled state', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    mockFetch.mockResolvedValueOnce(
      respond({ ok: true, flag: { ...flagA, rolloutPercent: 25 }, audit: [] }),
    );
    const input = screen.getByLabelText('نسبة توزيع PUBLIC_ALPHA');
    await user.clear(input);
    await user.type(input, '25');
    await user.click(screen.getAllByRole('button', { name: 'حفظ النسبة' })[0]);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const putCall = mockFetch.mock.calls.find((c) => (c[1] as { method: string }).method === 'PUT');
    expect(putCall?.[1]).toMatchObject({ body: { name: 'PUBLIC_ALPHA', enabled: false, rolloutPercent: 25 } });
  });

  it('refresh button reloads the list', async () => {
    const user = setupUser();
    renderIt();
    await screen.findByText('PUBLIC_ALPHA');
    await user.click(screen.getByRole('button', { name: /تحديث/ }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  });

  it('renders audit entries for creation and for changes', async () => {
    mockFetch.mockResolvedValue(
      respond({
        ok: true,
        flags: [flagA],
        audit: [
          { id: 1, name: 'PUBLIC_ALPHA', oldEnabled: null, enabled: false, oldRolloutPercent: null, rolloutPercent: 100, changedBy: 'admin-1', changedAt: 1700000000 },
          { id: 2, name: 'PUBLIC_ALPHA', oldEnabled: false, enabled: true, oldRolloutPercent: 100, rolloutPercent: 40, changedBy: 'admin-2', changedAt: 1700000500 },
        ],
      }),
    );
    renderIt();
    expect(await screen.findByText('إنشاء المفتاح: معطّلة (100%)')).toBeInTheDocument();
    expect(screen.getByText('من معطّلة (100%) إلى مفعّلة (40%)')).toBeInTheDocument();
    expect(screen.getByText('admin-1')).toBeInTheDocument();
    expect(screen.getByText('admin-2')).toBeInTheDocument();
  });
});
