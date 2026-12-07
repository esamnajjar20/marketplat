/**
 * AdminDeveloperToolsControl: role gate, initial load, toggle, save failure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminDeveloperToolsControl } from '@/components/admin/AdminDeveloperToolsControl';
import { adminApi } from '@/api/admin.api';
import { loadAdminDeveloperToolsSetting, publishAdminDeveloperToolsSetting } from '@/lib/adminDeveloperToolsSetting';

vi.mock('@/api/admin.api', () => ({ adminApi: { setDeveloperToolsSetting: vi.fn() } }));
vi.mock('@/lib/adminDeveloperToolsSetting', () => ({
  loadAdminDeveloperToolsSetting: vi.fn(),
  publishAdminDeveloperToolsSetting: vi.fn(),
}));
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) },
}));
let mockRole: string | undefined = 'ADMIN';
vi.mock('@/store/auth.store', () => ({
  selectUser: (s: { user: unknown }) => s.user,
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ user: mockRole ? { role: mockRole } : null }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockRole = 'ADMIN';
  vi.mocked(loadAdminDeveloperToolsSetting).mockResolvedValue({ value: { enabled: false, updatedAt: null } } as never);
});

describe('AdminDeveloperToolsControl', () => {
  it.each(['USER', 'MODERATOR', undefined])('renders nothing for role %s and does not load', (role) => {
    mockRole = role;
    const { container } = render(<AdminDeveloperToolsControl />);
    expect(container).toBeEmptyDOMElement();
    expect(loadAdminDeveloperToolsSetting).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])('shows the control for %s', async (role) => {
    mockRole = role;
    render(<AdminDeveloperToolsControl />);
    expect(await screen.findByRole('button', { name: /معلّقة — اضغط للتفعيل/ })).toBeInTheDocument();
  });

  it('is disabled with a loading label until the setting loads', async () => {
    let resolve!: (v: unknown) => void;
    vi.mocked(loadAdminDeveloperToolsSetting).mockReturnValue(new Promise((r) => { resolve = r; }) as never);
    render(<AdminDeveloperToolsControl />);
    expect(screen.getByRole('button', { name: /جارٍ التحميل/ })).toBeDisabled();
    resolve({ value: { enabled: true, updatedAt: null } });
    expect(await screen.findByRole('button', { name: /مفعّلة — اضغط للتعليق/ })).toBeEnabled();
  });

  it('shows the enabled state and last update time when set', async () => {
    vi.mocked(loadAdminDeveloperToolsSetting).mockResolvedValue({ value: { enabled: true, updatedAt: '2026-12-01T10:00:00.000Z' } } as never);
    render(<AdminDeveloperToolsControl />);
    const button = await screen.findByRole('button', { name: /مفعّلة — اضغط للتعليق/ });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/آخر تعديل:/)).toBeInTheDocument();
  });

  it('has no last-update line when never changed', async () => {
    render(<AdminDeveloperToolsControl />);
    await screen.findByRole('button', { name: /معلّقة/ });
    expect(screen.queryByText(/آخر تعديل:/)).not.toBeInTheDocument();
  });

  it('shows an error toast when the setting cannot be read', async () => {
    vi.mocked(loadAdminDeveloperToolsSetting).mockRejectedValue(new Error('x'));
    render(<AdminDeveloperToolsControl />);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('تعذّر قراءة إعدادات أدوات المطوّر'));
    expect(await screen.findByRole('button', { name: /معلّقة/ })).toBeEnabled();
  });

  it('enables the tools and publishes the saved value', async () => {
    const user = setupUser();
    vi.mocked(adminApi.setDeveloperToolsSetting).mockResolvedValue({ data: { data: { enabled: true, updatedAt: '2026-12-07T00:00:00.000Z' } } } as never);
    render(<AdminDeveloperToolsControl />);
    await user.click(await screen.findByRole('button', { name: /معلّقة/ }));
    expect(adminApi.setDeveloperToolsSetting).toHaveBeenCalledWith(true);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تفعيل أدوات المطوّر لجميع حسابات الإدارة'));
    expect(publishAdminDeveloperToolsSetting).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, updatedAt: '2026-12-07T00:00:00.000Z' }));
    expect(await screen.findByRole('button', { name: /مفعّلة/ })).toBeInTheDocument();
  });

  it('suspends the tools when currently enabled', async () => {
    const user = setupUser();
    vi.mocked(loadAdminDeveloperToolsSetting).mockResolvedValue({ value: { enabled: true, updatedAt: null } } as never);
    vi.mocked(adminApi.setDeveloperToolsSetting).mockResolvedValue({ data: { data: { enabled: false } } } as never);
    render(<AdminDeveloperToolsControl />);
    await user.click(await screen.findByRole('button', { name: /مفعّلة/ }));
    expect(adminApi.setDeveloperToolsSetting).toHaveBeenCalledWith(false);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تعليق أدوات المطوّر'));
  });

  it('trusts the server value over the requested one', async () => {
    const user = setupUser();
    vi.mocked(adminApi.setDeveloperToolsSetting).mockResolvedValue({ data: { data: { enabled: false } } } as never);
    render(<AdminDeveloperToolsControl />);
    await user.click(await screen.findByRole('button', { name: /معلّقة/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('تم تعليق أدوات المطوّر'));
    expect(screen.getByRole('button', { name: /معلّقة/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not publish when the response has no data', async () => {
    const user = setupUser();
    vi.mocked(adminApi.setDeveloperToolsSetting).mockResolvedValue({ data: { data: null } } as never);
    render(<AdminDeveloperToolsControl />);
    await user.click(await screen.findByRole('button', { name: /معلّقة/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(publishAdminDeveloperToolsSetting).not.toHaveBeenCalled();
  });

  it('shows an error toast and keeps the state when saving fails', async () => {
    const user = setupUser();
    vi.mocked(adminApi.setDeveloperToolsSetting).mockRejectedValue(new Error('x'));
    render(<AdminDeveloperToolsControl />);
    await user.click(await screen.findByRole('button', { name: /معلّقة/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('تعذّر حفظ إعداد أدوات المطوّر'));
    expect(screen.getByRole('button', { name: /معلّقة/ })).toBeEnabled();
    expect(publishAdminDeveloperToolsSetting).not.toHaveBeenCalled();
  });
});
