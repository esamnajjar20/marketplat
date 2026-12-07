import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OfflineControlClient } from '@/components/settings/OfflineControlClient';

const m = vi.hoisted(() => ({
  online: true,
  mode: 'fast' as string,
  setMode: vi.fn(),
  snap: null as unknown,
  readSnapshot: vi.fn(),
  clearSnapshot: vi.fn(async () => undefined),
  known: [] as { route: string; personal: boolean }[],
  cached: [] as { route: string; personal: boolean }[],
  audits: new Map<string, unknown>(),
  clearRoute: vi.fn(async () => undefined),
  cancel: vi.fn(), resetCancel: vi.fn(), cancelled: false,
  pipeline: vi.fn(async () => ({ ran: true })),
  progressCb: null as null | ((p: unknown) => void),
  persist: vi.fn(async () => 'granted'),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => m.online }));
vi.mock('@/store/auth.store', () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'u1' } }), selectUser: (s: { user: unknown }) => s.user }));
vi.mock('@/components/offline/OfflineFreshnessBadge', () => ({ OfflineFreshnessBadge: () => <span data-testid="fresh" /> }));
vi.mock('@/components/settings/OfflineRoutesList', () => ({ OfflineRoutesList: () => <div data-testid="routes-list" /> }));
vi.mock('@/lib/warmingPreferences', () => ({
  getWarmingMode: () => m.mode, setWarmingMode: m.setMode,
  WARMING_MODE_LABELS: { fast: 'سريع', full: 'كامل', off: 'إيقاف' },
  WARMING_MODE_DESCRIPTIONS: { fast: 'وصف سريع', full: 'وصف كامل', off: 'وصف إيقاف' },
}));
vi.mock('@/lib/offlineWarmingState', () => ({ readSnapshot: m.readSnapshot, clearSnapshot: m.clearSnapshot }));
vi.mock('@/lib/offlineStoragePressure', () => ({ requestPersistentStorageFromUserGesture: m.persist }));
vi.mock('@/lib/offlineRouteShells', () => ({
  requestWarmingCancel: m.cancel, resetWarmingCancel: m.resetCancel, isWarmingCancelled: () => m.cancelled,
  getKnownRoutes: () => m.known, getCachedRouteEntries: async () => m.cached,
  clearSingleRouteCache: m.clearRoute,
  inspectRouteCaches: async () => m.audits,
}));
vi.mock('@/lib/offlineWarmingPipeline', () => ({ runWarmingPipeline: m.pipeline }));
vi.mock('@/lib/warmingProgress', () => ({
  subscribeWarmingProgress: (cb: (p: unknown) => void) => { m.progressCb = cb; return () => { m.progressCb = null; }; },
}));

beforeEach(() => {
  vi.clearAllMocks();
  m.online = true; m.mode = 'fast'; m.cancelled = false;
  m.snap = { routes: { '/a': { status: 'complete', warmedAt: Date.now() - 120_000 } }, liveUrls: ['x', 'y'] };
  m.readSnapshot.mockImplementation(async () => m.snap);
  m.known = [{ route: '/a', personal: false }, { route: '/b', personal: false }, { route: '/me', personal: true }];
  m.cached = [];
  m.audits = new Map([
    ['public:/a', { complete: true, htmlPresent: true }],
    ['public:/b', { complete: false, htmlPresent: true }],
    ['personal:/me', { complete: true, htmlPresent: true }],
  ]);
  m.pipeline.mockResolvedValue({ ran: true });
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  const names = ['market-static-v1', 'market-core-v2', 'market-images-v1', 'market-warming-staging'];
  vi.stubGlobal('caches', { keys: async () => names, delete: vi.fn(async () => true) });
});

const ready = async () => { render(<OfflineControlClient />); await waitFor(() => expect(screen.getAllByText('1').length).toBe(2)); };
const btn = (name: RegExp | string) => screen.getByRole('button', { name });

describe('OfflineControlClient status', () => {
  it('shows complete counts, last warmed age and the freshness badge', async () => {
    render(<OfflineControlClient />);
    await waitFor(() => expect(screen.getAllByText('1').length).toBe(2));
    expect(screen.getByText(/قبل 2 د/)).toBeInTheDocument();
    expect(screen.getByTestId('fresh')).toBeInTheDocument();
    expect(screen.getByTestId('routes-list')).toBeInTheDocument();
  });

  it('shows dashes while no snapshot could be read', async () => {
    m.readSnapshot.mockRejectedValue(new Error('idb'));
    render(<OfflineControlClient />);
    await waitFor(() => expect(screen.getAllByText('—').length).toBeGreaterThan(0));
  });

  it('shows the offline banner and disables warming actions when offline', async () => {
    m.online = false;
    render(<OfflineControlClient />);
    expect(screen.getByText(/غير متصل/)).toBeInTheDocument();
    expect(btn(/ابدأ التسخين الآن/)).toBeDisabled();
    expect(btn(/أكمل الناقص/)).toBeDisabled();
    expect(btn(/أعد التحميل من الصفر/)).toBeDisabled();
    expect(btn(/امسح كل التسخين/)).not.toBeDisabled();
  });

  it('disables start in off mode', () => {
    m.mode = 'off';
    render(<OfflineControlClient />);
    expect(btn(/ابدأ التسخين الآن/)).toBeDisabled();
  });
});

describe('OfflineControlClient mode selection', () => {
  it('fast and full are locked; off is selectable and saves', async () => {
    m.mode = 'off';
    render(<OfflineControlClient />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(screen.getByRole('radio', { name: /إيقاف/ })).toBeEnabled();
    expect(screen.getByRole('radio', { name: /سريع/ })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: /إيقاف/ }));
    expect(m.setMode).toHaveBeenCalledWith('off');
    expect(m.toast.success).toHaveBeenCalledWith('تم الحفظ: إيقاف');
  });

  it('blocks a mode change while warming is active', async () => {
    m.mode = 'off';
    render(<OfflineControlClient />);
    act(() => m.progressCb?.({ active: true, completed: 3, total: 10 }));
    expect(screen.getByRole('radio', { name: /إيقاف/ })).toBeDisabled();
    expect(btn(/جاري التسخين… 3 \/ 10/)).toBeDisabled();
    expect(btn(/ألغِ التسخين الجاري/)).toBeEnabled();
  });
});

describe('OfflineControlClient actions', () => {
  it('start runs the pipeline with force and reports completion', async () => {
    await ready();
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith('انتهى التسخين'));
    expect(m.pipeline).toHaveBeenCalledWith({ authenticated: true, force: true });
    expect(m.persist).toHaveBeenCalled();
    expect(m.resetCancel).toHaveBeenCalled();
  });

  it('start says so when another pass already runs', async () => {
    m.pipeline.mockResolvedValue({ ran: false });
    await ready();
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    await waitFor(() => expect(m.toast.info).toHaveBeenCalledWith('التسخين يعمل بالفعل في الخلفية — حاول بعد قليل'));
    expect(m.toast.success).not.toHaveBeenCalled();
  });

  it('start reports a cancelled run and a failure', async () => {
    m.cancelled = true;
    await ready();
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    await waitFor(() => expect(m.toast.info).toHaveBeenCalledWith('أُلغي التسخين'));
    m.cancelled = false;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.pipeline.mockRejectedValue(new Error('x'));
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('فشل التسخين'));
  });

  it('start refuses when navigator reports offline at click time', async () => {
    await ready();
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    expect(m.toast.error).toHaveBeenCalledWith('لا يمكن بدء تجهيز الصفحات دون اتصال بالإنترنت');
    expect(m.pipeline).not.toHaveBeenCalled();
  });

  it('cancel requests a warming cancel while something runs', async () => {
    await ready();
    act(() => m.progressCb?.({ active: true, completed: 1, total: 4 }));
    await userEvent.click(btn(/ألغِ التسخين الجاري/));
    expect(m.cancel).toHaveBeenCalled();
    expect(m.toast.info).toHaveBeenCalledWith('سيُوقف عند اكتمال الصفحة الحالية');
  });

  it('resume clears only routes that are not complete, then re-warms', async () => {
    await ready();
    await userEvent.click(btn(/أكمل الناقص/));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith('بدأ استكمال التسخين — 2 صفحة ناقصة'));
    expect(m.clearRoute).toHaveBeenCalledWith('/b', false);
    expect(m.clearRoute).toHaveBeenCalledWith('/me', true);
    expect(m.clearRoute).not.toHaveBeenCalledWith('/a', false);
  });

  it('resume warns when the pipeline did not start and reports failures', async () => {
    m.pipeline.mockResolvedValue({ ran: false });
    await ready();
    await userEvent.click(btn(/أكمل الناقص/));
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalled());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.clearRoute.mockRejectedValueOnce(new Error('x'));
    await userEvent.click(btn(/أكمل الناقص/));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('فشل الاستئناف'));
  });

  it('full reset asks first, clears every route, then re-warms', async () => {
    await ready();
    await userEvent.click(btn(/أعد التحميل من الصفر/));
    expect(m.clearRoute).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'أعد التحميل' }));
    await waitFor(() => expect(m.clearRoute).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalled());
    expect(m.pipeline).toHaveBeenCalled();
  });

  it('full reset reports when warming did not start after clearing', async () => {
    m.pipeline.mockResolvedValue({ ran: false });
    await ready();
    await userEvent.click(btn(/أعد التحميل من الصفر/));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'أعد التحميل' }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalled());
  });

  it('clear warming deletes only warming caches, the snapshot and throttle markers', async () => {
    localStorage.setItem('marketplat:route-shells:last-warmed', '1');
    localStorage.setItem('marketplat:drip-last-pass', '1');
    localStorage.setItem('other', 'keep');
    await ready();
    await userEvent.click(btn(/امسح كل التسخين/));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'امسح' }));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith('حُذف 3 كاش + snapshot'));
    const del = (globalThis.caches as unknown as { delete: ReturnType<typeof vi.fn> }).delete;
    expect(del).toHaveBeenCalledWith('market-static-v1');
    expect(del).not.toHaveBeenCalledWith('market-images-v1');
    expect(m.clearSnapshot).toHaveBeenCalled();
    expect(localStorage.getItem('marketplat:route-shells:last-warmed')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
  });

  it('clear warming reports failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.clearSnapshot.mockRejectedValueOnce(new Error('x'));
    await ready();
    await userEvent.click(btn(/امسح كل التسخين/));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'امسح' }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('فشل مسح الكاش'));
  });

  it('shows a storage hint when persistence is denied', async () => {
    m.persist.mockResolvedValue('denied');
    await ready();
    await userEvent.click(btn(/ابدأ التسخين الآن/));
    await waitFor(() => expect(m.toast.info).toHaveBeenCalledWith(expect.stringContaining('امتلاء مساحة التخزين')));
  });
});
