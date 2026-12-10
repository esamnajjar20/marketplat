import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const m = vi.hoisted(() => ({
  user: { id: 'u1' } as null | { id: string },
  hydrated: true,
  online: true,
  drafts: 0,
  queued: 0,
  counts: { pending: 0, failed: 0 },
  wifiOnly: false,
  autoNow: true,
  activity: [] as unknown[],
  replay: vi.fn(async () => undefined),
  setWifi: vi.fn(),
  log: vi.fn(),
  clear: vi.fn(),
  lifecycle: null as null | ((e: { type: string }) => void),
}));

vi.mock('next/dynamic', () => ({
  default: () => () => <div data-testid="tab-body" />,
}));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: m.user, isHydrated: m.hydrated }),
  selectUser: (s: { user: unknown }) => s.user,
  selectIsHydrated: (s: { isHydrated: boolean }) => s.isHydrated,
}));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => m.online }));
vi.mock('@/hooks/usePendingDraftsCount', () => ({ usePendingDraftsCount: () => m.drafts }));
vi.mock('@/hooks/useQueuedRequestCount', () => ({ useQueuedRequestCount: () => m.queued }));
vi.mock('@/lib/networkLifecycle', () => ({
  subscribeNetworkLifecycle: (cb: (e: { type: string }) => void) => { m.lifecycle = cb; return () => undefined; },
}));
vi.mock('@/lib/offlineQueue', () => ({
  getQueuedRequestCounts: async () => m.counts,
  requestQueueReplay: m.replay,
}));
vi.mock('@/lib/offlineHubPrefs', () => ({
  getWifiOnlySync: () => m.wifiOnly,
  setWifiOnlySync: m.setWifi,
  shouldAutoSyncNow: () => m.autoNow,
  describeNetworkForSync: () => 'Wi‑Fi',
}));
vi.mock('@/lib/offlineActivityLog', () => ({
  listOfflineActivity: () => m.activity,
  logOfflineActivity: m.log,
  clearOfflineActivity: m.clear,
  formatActivityTime: () => '10:00',
  getActivityKindLabel: () => 'مزامنة',
}));
vi.mock('@/lib/backgroundTask', () => ({ reportBackgroundFailure: vi.fn() }));

import { OfflineHub } from '@/components/offline/OfflineHub';

describe('OfflineHub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    m.user = { id: 'u1' }; m.hydrated = true; m.online = true; m.drafts = 0; m.queued = 0;
    m.counts = { pending: 0, failed: 0 }; m.wifiOnly = false; m.autoNow = true; m.activity = [];
  });

  it('renders the header, tabs and first tab body for a signed-in user', async () => {
    render(<OfflineHub initialTab={null} />);
    expect(screen.getByRole('heading', { name: 'مركز الأوفلاين' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').length).toBeGreaterThanOrEqual(5);
    expect(screen.getAllByTestId('tab-body').length).toBeGreaterThan(0);
  });

  it('falls back to a visible tab for guests who request a hidden one', () => {
    m.user = null;
    render(<OfflineHub initialTab="sync" />);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-saved');
  });

  it('renders a real selected tab while auth loads, then restores the requested tab', () => {
    m.user = null;
    m.hydrated = false;
    const { rerender } = render(<OfflineHub initialTab="sync" />);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-saved');
    expect(screen.getByRole('tab', { selected: true })).toHaveAttribute('id', 'offline-tab-saved');

    m.user = { id: 'u1' };
    m.hydrated = true;
    rerender(<OfflineHub initialTab="sync" />);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-sync');
  });

  it('returns to the default tab when navigation has no tab query', () => {
    render(<OfflineHub initialTab="sync" />);
    window.history.replaceState({}, '', '/offline');
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-storage');
  });

  it('shows only guest tabs when signed out', () => {
    m.user = null;
    render(<OfflineHub initialTab={null} />);
    expect(screen.getAllByRole('tab').length).toBeLessThan(6);
    expect(screen.queryByRole('tab', { name: /مسودات/ })).not.toBeInTheDocument();
  });

  it('switches tabs and updates the URL without navigating', async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(window.history, 'replaceState');
    render(<OfflineHub initialTab={null} />);
    await user.click(screen.getByRole('tab', { name: /مزامنة/ }));
    expect(spy).toHaveBeenCalled();
    expect(String(spy.mock.calls.at(-1)?.[2])).toContain('tab=sync');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-sync');
    spy.mockRestore();
  });

  it('sync tab: all synced state for signed-in online user', async () => {
    render(<OfflineHub initialTab="sync" />);
    expect(await screen.findByText('كل شيء مُزامَن')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('sync tab: offline headline', () => {
    m.online = false;
    render(<OfflineHub initialTab="sync" />);
    expect(screen.getByText('أنت غير متصل حالياً')).toBeInTheDocument();
  });

  it('sync tab: failed and pending counts drive the headline', async () => {
    m.queued = 2; m.drafts = 1; m.counts = { pending: 2, failed: 3 };
    render(<OfflineHub initialTab="sync" />);
    expect(await screen.findByText('3 عملية تحتاج انتباهك')).toBeInTheDocument();
    expect(screen.getByText('معلّق: 2')).toBeInTheDocument();
    expect(screen.getByText('مسودات: 1')).toBeInTheDocument();
  });

  it('sync tab: pending only offers retry-all and drafts shortcut', async () => {
    const user = userEvent.setup();
    m.queued = 4; m.drafts = 2;
    render(<OfflineHub initialTab="sync" />);
    expect(screen.getByText('4 بانتظار الإرسال')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إرسال المعلّق الآن' }));
    await waitFor(() => expect(m.replay).toHaveBeenCalled());
    expect(m.log).toHaveBeenCalledWith('queue_retry', expect.any(String));
    await user.click(screen.getByRole('button', { name: 'عرض المسودات' }));
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-drafts');
  });

  it('sync tab: logs a failure when replay throws', async () => {
    const user = userEvent.setup();
    m.queued = 1;
    m.replay.mockRejectedValueOnce(new Error('sw'));
    render(<OfflineHub initialTab="sync" />);
    await user.click(screen.getByRole('button', { name: 'إرسال المعلّق الآن' }));
    await waitFor(() => expect(m.log).toHaveBeenCalledWith('sync_fail', 'فشلت إعادة الإرسال'));
  });

  it('sync tab: drafts-only headline', () => {
    m.drafts = 3;
    render(<OfflineHub initialTab="sync" />);
    expect(screen.getByText('3 مسودة غير مكتملة')).toBeInTheDocument();
  });

  it('wifi-only toggle saves the preference and logs when auto sync is deferred', async () => {
    const user = userEvent.setup();
    m.autoNow = false;
    render(<OfflineHub initialTab="sync" />);
    await user.click(screen.getByRole('switch'));
    expect(m.setWifi).toHaveBeenCalledWith(true);
    expect(m.log).toHaveBeenCalledWith('sync_skipped_wifi', expect.any(String));
  });

  it('activity panel lists entries and clears them', async () => {
    const user = userEvent.setup();
    m.activity = [{ id: 'a1', kind: 'queue_retry', message: 'تم', at: Date.now() }];
    render(<OfflineHub initialTab="sync" />);
    expect(screen.getByText('آخر النشاط')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'مسح السجل' }));
    expect(m.clear).toHaveBeenCalled();
    expect(screen.queryByText('آخر النشاط')).not.toBeInTheDocument();
  });

  it('refreshes the failed count when the network comes back', async () => {
    render(<OfflineHub initialTab="sync" />);
    m.counts = { pending: 0, failed: 5 };
    act(() => { m.lifecycle?.({ type: 'online' }); });
    expect(await screen.findByText('5 عملية تحتاج انتباهك')).toBeInTheDocument();
  });

  it('follows popstate to another tab', async () => {
    render(<OfflineHub initialTab={null} />);
    window.history.replaceState({}, '', '/offline?tab=storage');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-storage');
  });

  it('intercepts in-panel links to /offline and switches tab', async () => {
    const user = userEvent.setup();
    render(<OfflineHub initialTab="sync" />);
    const panel = screen.getByRole('tabpanel');
    const a = document.createElement('a');
    a.href = '/offline?tab=storage';
    a.textContent = 'تخزين';
    panel.appendChild(a);
    await user.click(a);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'offline-panel-storage');
  });
});
