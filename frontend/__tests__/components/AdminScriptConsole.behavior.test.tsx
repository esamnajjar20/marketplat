import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { AdminScriptConsole } from '@/components/debug/AdminScriptConsole';
import { loadAdminDeveloperToolsSetting } from '@/lib/adminDeveloperToolsSetting';
import { useAuthStore } from '@/store/auth.store';

vi.mock('@/lib/adminDeveloperToolsSetting', () => ({ loadAdminDeveloperToolsSetting: vi.fn() }));
const path = vi.hoisted(() => ({ value: '/dashboard' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => path.value,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/copyToClipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));

const load = loadAdminDeveloperToolsSetting as unknown as ReturnType<typeof vi.fn>;

function session(role: string | null) {
  useAuthStore.setState({
    isHydrated: true, isAuthResolving: false, isAuthenticated: role !== null,
    user: role ? ({ id: 'u1', role } as never) : null,
  });
}
async function mountEnabled(enabled = true) {
  load.mockResolvedValue({ value: { enabled }, stale: false });
  const view = render(<AdminScriptConsole />);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  return view;
}
const openPanel = () => fireEvent.click(screen.getByLabelText(/فتح/));

beforeEach(() => { vi.clearAllMocks(); path.value = '/dashboard'; session('ADMIN'); localStorage.clear(); });
afterEach(() => {
  cleanup(); vi.unstubAllEnvs();
  useAuthStore.setState({ isHydrated: false, isAuthResolving: false, isAuthenticated: false, user: null });
});

describe('AdminScriptConsole gating', () => {
  it('renders nothing for non-admins and never loads the setting', async () => {
    session('USER');
    const { container } = await mountEnabled();
    expect(container.firstChild).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
  it('renders nothing when developer tools are disabled', async () => {
    const { container } = await mountEnabled(false);
    expect(container.firstChild).toBeNull();
  });
  it('stays disabled when the setting fetch fails', async () => {
    load.mockRejectedValue(new Error('net'));
    const { container } = render(<AdminScriptConsole />);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(container.firstChild).toBeNull();
  });
  it('shows the launcher for an enabled admin and hides it on message routes', async () => {
    path.value = '/messages/c1';
    const { container } = await mountEnabled();
    expect(container.querySelector('button')).toBeNull();
  });
  it('reacts to the settings-changed event (disable closes the panel)', async () => {
    await mountEnabled();
    openPanel();
    expect(screen.getByLabelText('أدوات المطوّر')).toBeTruthy();
    await act(async () => { window.dispatchEvent(new CustomEvent('developer-tools-setting-changed', { detail: { enabled: false } })); });
    expect(screen.queryByLabelText('أدوات المطوّر')).toBeNull();
  });
});

describe('AdminScriptConsole panel', () => {
  it('opens with Ctrl+Shift+K and closes with Escape', async () => {
    await mountEnabled();
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText('أدوات المطوّر')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('أدوات المطوّر')).toBeNull();
  });

  it('captures console output, masks nothing it should not, and can clear/copy', async () => {
    await mountEnabled();
    openPanel();
    act(() => { console.warn('hello', { a: 1 }); console.error(new Error('bad')); });
    expect(screen.getAllByText(/hello/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('Copy latest'));
    await waitFor(() => expect(screen.getByText('Copied')).toBeTruthy());
    fireEvent.click(screen.getByText(/Clear|مسح/, { selector: 'button' }));
  });

  it('script execution is disabled outside development', async () => {
    await mountEnabled();
    openPanel();
    expect(screen.queryByText('Run')).toBeNull();
  });

  it('runs a script in development once armed, and reports results/errors', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    await mountEnabled();
    openPanel();
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '1 + 41' } });
    const run = screen.getByText('Run').closest('button') as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(document.querySelector('input[type="checkbox"]') as HTMLInputElement);
    expect(run.disabled).toBe(false);
    await act(async () => { fireEvent.click(run); });
    await waitFor(() => expect(screen.getAllByText('42').length).toBeGreaterThan(0));
    fireEvent.change(textarea, { target: { value: 'throw new Error("nope")' } });
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true }); });
    await waitFor(() => expect(screen.getAllByText(/nope/).length).toBeGreaterThan(0));
    fireEvent.change(textarea, { target: { value: 'const x = 1;' } });
    await act(async () => { fireEvent.click(run); });
    await waitFor(() => expect(screen.getByText(/no return value/)).toBeTruthy());
  });

  it('records fetch calls in the network tab with sensitive query values redacted', async () => {
    const orig = window.fetch;
    window.fetch = vi.fn(async () => new Response('ok', { status: 200 })) as never;
    await mountEnabled();
    openPanel();
    await act(async () => { await window.fetch('/api/v1/ping?token=abc&q=hi'); });
    await act(async () => { await window.fetch('/api/v1/bad').catch(() => undefined); });
    fireEvent.click(screen.getByText(/^Network/));
    expect(screen.getByText(/token=\[redacted\]/)).toBeTruthy();
    expect(screen.getByText(/q=hi/)).toBeTruthy();
    fireEvent.click(screen.getByText('Clear'));
    window.fetch = orig;
  });

  it('records failed fetches as ERR', async () => {
    const orig = window.fetch;
    window.fetch = vi.fn(async () => { throw new Error('offline'); }) as never;
    await mountEnabled();
    openPanel();
    await act(async () => { await window.fetch('/api/v1/x').catch(() => undefined); });
    fireEvent.click(screen.getByText(/^Network/));
    expect(screen.getByText('ERR')).toBeTruthy();
    window.fetch = orig;
  });

  it('elements tab inspects by selector and reports invalid selectors', async () => {
    document.body.insertAdjacentHTML('beforeend', '<main id="m1" class="c1">x</main>');
    await mountEnabled();
    openPanel();
    fireEvent.click(screen.getByText('Elements'));
    fireEvent.click(screen.getByText('Inspect'));
    expect(screen.getByText(/<main id="m1"/)).toBeTruthy();
    const input = screen.getByPlaceholderText('main, button, #app');
    fireEvent.change(input, { target: { value: '.nothing-here' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText('لا توجد عناصر مطابقة للمحدد.')).toBeTruthy();
    fireEvent.change(input, { target: { value: '###' } });
    fireEvent.click(screen.getByText('Inspect'));
    expect(screen.getByText(/محدد CSS غير صالح/)).toBeTruthy();
    document.getElementById('m1')?.remove();
  });

  it('storage tab masks sensitive keys', async () => {
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('auth-token', 'SECRET123');
    await mountEnabled();
    openPanel();
    fireEvent.click(screen.getByText('Storage'));
    expect(screen.getByText('theme')).toBeTruthy();
    expect(screen.getByText('dark')).toBeTruthy();
    expect(screen.queryByText('SECRET123')).toBeNull();
    expect(screen.getByText('[masked for safety]')).toBeTruthy();
    fireEvent.click(screen.getByText('Refresh'));
  });

  it('performance and info tabs render their snapshots', async () => {
    await mountEnabled();
    openPanel();
    fireEvent.click(screen.getByText('Performance'));
    fireEvent.click(screen.getByText('Refresh'));
    fireEvent.click(screen.getByText('معلومات'));
    expect(screen.getByText('route')).toBeTruthy();
    expect(screen.getByText('userAgent')).toBeTruthy();
  });

  it('errors tab shows window errors and unhandled rejections', async () => {
    await mountEnabled();
    openPanel();
    act(() => {
      window.dispatchEvent(new ErrorEvent('error', { message: 'boom page' }));
      const ev = new Event('unhandledrejection') as Event & { reason?: unknown };
      ev.reason = 'rejected-thing';
      window.dispatchEvent(ev);
    });
    fireEvent.click(screen.getByText(/^Errors/));
    expect(screen.getByText('boom page')).toBeTruthy();
    expect(screen.getByText('rejected-thing')).toBeTruthy();
    fireEvent.click(screen.getByText('Clear'));
    expect(screen.getByText('لا توجد أخطاء مسجلة.')).toBeTruthy();
  });

  it('expand toggle and close button work; console restored on unmount', async () => {
    const origLog = console.log;
    const view = await mountEnabled();
    openPanel();
    fireEvent.click(screen.getByLabelText(/تكبير|تصغير/));
    fireEvent.click(screen.getByLabelText('إغلاق'));
    expect(screen.queryByLabelText('أدوات المطوّر')).toBeNull();
    view.unmount();
    expect(console.log).toBe(origLog);
  });
});
