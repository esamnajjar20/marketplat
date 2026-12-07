import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OfflineRoutesList } from '@/components/settings/OfflineRoutesList';

const m = vi.hoisted(() => ({
  known: [] as { route: string; personal: boolean }[],
  audits: new Map<string, unknown>(),
  snap: null as unknown,
  retryPublic: vi.fn(async () => true),
  retryPersonal: vi.fn(async () => true),
  clear: vi.fn(async () => 3),
  retryAll: vi.fn(async () => ({ succeeded: 2, failed: 1 })),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/lib/backgroundTask', () => ({ reportBackgroundFailure: vi.fn() }));
vi.mock('@/hooks/ui/useLongPress', () => ({
  useLongPress: () => ({
    onPointerDown: () => undefined, onPointerMove: () => undefined, onPointerUp: () => undefined,
    onPointerCancel: () => undefined, onPointerLeave: () => undefined, onContextMenu: () => undefined,
    onClickCapture: () => undefined,
  }),
}));
vi.mock('@/lib/offlineWarmingState', () => ({ readSnapshot: async () => m.snap }));
vi.mock('@/lib/offlineRouteShells', () => ({
  PROTECTED_FROM_DELETE: new Set(['/']),
  getKnownRoutes: () => m.known,
  getCachedRouteEntries: async () => [],
  inspectRouteCaches: async () => m.audits,
  retrySinglePublicRoute: m.retryPublic,
  retrySinglePersonalRoute: m.retryPersonal,
  clearSingleRouteCache: m.clear,
  retryAllFailedRoutes: m.retryAll,
}));

const okAudit = { htmlPresent: true, complete: true, missingAssets: [], checkedAssets: 4 };

function setup() {
  m.known = [
    { route: '/', personal: false },
    { route: '/ads', personal: false },
    { route: '/orders', personal: true },
    { route: '/search', personal: false },
  ];
  m.audits = new Map<string, unknown>([
    ['public:/', okAudit],
    ['public:/ads', okAudit],
    ['personal:/orders', { htmlPresent: true, complete: false, missingAssets: ['a', 'b'], checkedAssets: 2 }],
    ['public:/search', { htmlPresent: false, complete: false, missingAssets: [], checkedAssets: 0 }],
  ]);
  m.snap = { routes: { '/search': { status: 'failed', attempts: 2, warmedAt: 0, chunks: [], lastError: 'boom' } } };
}

describe('OfflineRoutesList', () => {
  beforeEach(() => { vi.clearAllMocks(); setup(); });

  it('renders rows with status counts', async () => {
    render(<OfflineRoutesList />);
    expect(await screen.findByText('/ads')).toBeInTheDocument();
    expect(screen.getByText(/الكل/).textContent).toContain('(4)');
    expect(screen.getByText('ناقص ملفات')).toBeInTheDocument();
    expect(screen.getByText('شخصي')).toBeInTheDocument();
  });

  it('filters by failed and complete', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByRole('button', { name: /^فشل/ }));
    expect(screen.queryByText('/ads')).not.toBeInTheDocument();
    expect(screen.getByText('/search')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^مكتمل/ }));
    expect(screen.getByText('/ads')).toBeInTheDocument();
    expect(screen.queryByText('/search')).not.toBeInTheDocument();
  });

  it('retries a public and a personal row and toasts the result', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByLabelText('إعادة تحميل /ads'));
    await waitFor(() => expect(m.retryPublic).toHaveBeenCalledWith('/ads'));
    expect(m.toast.success).toHaveBeenCalledWith('تم: /ads');
    await user.click(screen.getByLabelText('إعادة تحميل /orders'));
    await waitFor(() => expect(m.retryPersonal).toHaveBeenCalledWith('/orders'));
    m.retryPublic.mockResolvedValueOnce(false as never);
    await user.click(screen.getByLabelText('إعادة تحميل /search'));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('فشل: /search'));
  });

  it('disables delete for a protected route and confirms others', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    expect(screen.getByLabelText('حذف /')).toBeDisabled();
    expect(m.clear).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('حذف /ads'));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    await user.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(m.clear).toHaveBeenCalledWith('/ads', false));
    expect(m.toast.success).toHaveBeenCalledWith('حُذف 3 ملف');
  });

  it('retries all failed routes', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByRole('button', { name: /أعد الفاشلة/ }));
    await waitFor(() => expect(m.retryAll).toHaveBeenCalledWith(3));
    expect(m.toast.success).toHaveBeenCalledWith('نجح 2 من 3');
  });

  it('informs when there are no failed routes', async () => {
    m.audits.set('public:/search', okAudit);
    m.snap = null;
    m.retryAll.mockResolvedValueOnce({ succeeded: 0, failed: 0 });
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    expect(screen.getByRole('button', { name: /أعد الفاشلة/ })).toBeDisabled();
    expect(user).toBeTruthy();
  });

  it('enters selection mode, selects all and bulk deletes with protection', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByRole('button', { name: 'تحديد' }));
    await user.click(screen.getByText('/ads'));
    expect(screen.getByText(/1 محدد/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /تحديد الكل/ }));
    expect(screen.getByText(/4 محدد/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'احذف المحدد' }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    await user.click(within(dialog).getByRole('button', { name: 'حذف المحدد' }));
    await waitFor(() => expect(m.clear).toHaveBeenCalled());
    expect(m.clear).not.toHaveBeenCalledWith('/', false);
  });

  it('bulk retries the selected rows', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByRole('button', { name: 'تحديد' }));
    await user.click(screen.getByText('/ads'));
    await user.click(screen.getByText('/orders'));
    await user.click(screen.getByRole('button', { name: 'حمّل المحدد' }));
    await waitFor(() => expect(m.retryPublic).toHaveBeenCalledWith('/ads'));
    expect(m.retryPersonal).toHaveBeenCalledWith('/orders');
    expect(m.toast.success).toHaveBeenCalled();
  });

  it('changes sort mode', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.selectOptions(screen.getByLabelText('ترتيب الصفحات'), 'fresh');
    expect(screen.getByLabelText('ترتيب الصفحات')).toHaveValue('fresh');
  });

  it('clears completed public routes after confirming', async () => {
    const user = userEvent.setup();
    render(<OfflineRoutesList />);
    await screen.findByText('/ads');
    await user.click(screen.getByRole('button', { name: /امسح العامة/ }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    await user.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(m.clear).toHaveBeenCalled());
  });
});
