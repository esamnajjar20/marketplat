/**
 * AdminMonitoringCenter: overview metrics, status, tab switching, server alerts, acknowledge, errors.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminMonitoringCenter } from '@/components/admin/AdminMonitoringCenter';
import { useAdminSystemHealth } from '@/hooks/queries/useAdmin';
import { adminApi } from '@/api/admin.api';

const h = vi.hoisted(() => ({ requests: [] as unknown[], errors: [] as unknown[], online: true }));

vi.mock('@/hooks/queries/useAdmin', () => ({ useAdminSystemHealth: vi.fn() }));
vi.mock('@/api/admin.api', () => ({
  adminApi: {
    getMonitoringEvents: vi.fn(), getMonitoringAlerts: vi.fn(), getMonitoringHistory: vi.fn(), acknowledgeMonitoringAlert: vi.fn(),
  },
}));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => h.online }));
vi.mock('@/lib/polling', () => ({ canBackgroundPoll: () => true }));
vi.mock('@/lib/deviceErrorMonitor', () => ({
  DEVICE_ERRORS_EVENT: 'de', getDeviceErrorsAsync: () => Promise.resolve(h.errors),
}));
vi.mock('@/lib/networkRequestMonitor', () => ({ NETWORK_REQUESTS_EVENT: 'nr', getNetworkRequests: () => h.requests }));
vi.mock('@/components/shared/NetworkStatusBanner', () => ({ NetworkStatusBanner: () => null }));
vi.mock('@/components/admin/AdminSystemHealth', () => ({ AdminSystemHealth: () => <div>child-health</div> }));
vi.mock('@/components/admin/AdminDataIntegrityPanel', () => ({ AdminDataIntegrityPanel: () => <div>child-integrity</div> }));
vi.mock('@/components/admin/AdminSystemTools', () => ({ AdminSystemTools: () => <div>child-tools</div> }));
vi.mock('@/components/admin/AdminDeviceErrorsPanel', () => ({ AdminDeviceErrorsPanel: () => <div>child-errors</div> }));
vi.mock('@/components/admin/AdminNetworkRequestsPanel', () => ({ AdminNetworkRequestsPanel: () => <div>child-network</div> }));
vi.mock('@/components/admin/AdminConsolePanel', () => ({ AdminConsolePanel: () => <div>child-console</div> }));

const healthy = (over: Record<string, unknown> = {}) => ({
  data: { db: { ok: true }, redis: { ok: true }, checkedAt: '2026-12-07T00:00:00.000Z', ...over },
  isLoading: false, isError: false, isFetching: false, refetch: vi.fn(), dataUpdatedAt: 0,
});
const setHealth = (v: unknown) => vi.mocked(useAdminSystemHealth).mockReturnValue(v as never);
const ok = (data: unknown) => Promise.resolve({ data: { data } });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.clearAllMocks();
  h.requests = []; h.errors = []; h.online = true;
  setHealth(healthy());
  vi.mocked(adminApi.getMonitoringEvents).mockImplementation(() => ok({ events: [] }) as never);
  vi.mocked(adminApi.getMonitoringAlerts).mockImplementation(() => ok({ alerts: [] }) as never);
  vi.mocked(adminApi.getMonitoringHistory).mockImplementation(() => ok({ samples: [] }) as never);
  vi.mocked(adminApi.acknowledgeMonitoringAlert).mockResolvedValue({} as never);
});

const metricValue = (title: string) => screen.getByText(title, { selector: 'p' }).parentElement!.nextElementSibling!.textContent;

describe('AdminMonitoringCenter overview', () => {
  it('shows healthy services 2/2', async () => {
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('صحة الخدمات')).toBe('2/2');
  });

  it('shows 1/2 when redis is down', async () => {
    setHealth(healthy({ redis: { ok: false } }));
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('صحة الخدمات')).toBe('1/2');
  });

  it('shows a dash when health fails', async () => {
    setHealth({ ...healthy(), data: undefined, isError: true });
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('صحة الخدمات')).toBe('—');
    expect(metricValue('حالة القياس')).toBe('فشل الفحص');
  });

  it('does not present a 429 as an outage', async () => {
    setHealth({ ...healthy(), data: undefined, isError: true, error: { response: { status: 429 } } });
    render(<AdminMonitoringCenter />);
    await flush();
    expect(screen.getByText(/هذا ليس انقطاعًا/)).toBeInTheDocument();
    expect(screen.queryByText('غير متاح')).not.toBeInTheDocument();
  });

  it('shows an ellipsis while health loads', async () => {
    setHealth({ ...healthy(), data: undefined, isLoading: true });
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('صحة الخدمات')).toBe('…');
    expect(metricValue('حالة القياس')).toBe('قيد الفحص');
  });

  it('shows device connectivity', async () => {
    h.online = false;
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('اتصال هذا الجهاز')).toBe('غير متصل');
  });

  it('summarises recorded requests and failures', async () => {
    h.requests = [
      { outcome: 'success', durationMs: 100 },
      { outcome: 'http-error', durationMs: 300 },
      { outcome: 'network-error', durationMs: 200 },
    ];
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('طلبات الشبكة المسجّلة')).toBe('3');
    expect(screen.getByText('2 طلب فاشل من آخر 300 سجل محلي')).toBeInTheDocument();
    expect(metricValue('متوسط زمن الطلب')).toBe('200 ms');
  });

  it('formats slow durations in seconds', async () => {
    h.requests = [{ outcome: 'success', durationMs: 2500 }];
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('متوسط زمن الطلب')).toBe('2.50 ث');
  });

  it('shows dashes with no recorded requests or errors', async () => {
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('متوسط زمن الطلب')).toBe('—');
    expect(metricValue('آخر خطأ واجهة')).toBe('—');
  });

  it('counts UI errors and warnings by occurrence count', async () => {
    h.errors = [
      { severity: 'error', count: 3, occurredAt: '2026-12-07T01:00:00.000Z' },
      { severity: 'warning', count: 2, occurredAt: '2026-12-07T02:00:00.000Z' },
    ];
    render(<AdminMonitoringCenter />);
    await flush();
    expect(metricValue('أخطاء الواجهة')).toBe('3');
    expect(screen.getByText('2 تحذيرًا محليًا مسجّلًا')).toBeInTheDocument();
    expect(metricValue('آخر خطأ واجهة')).not.toBe('—');
  });

  it('refreshes health, local and server data on the refresh button', async () => {
    const user = setupUser();
    const refetch = vi.fn();
    setHealth({ ...healthy(), refetch });
    render(<AdminMonitoringCenter />);
    await flush();
    const calls = vi.mocked(adminApi.getMonitoringAlerts).mock.calls.length;
    await user.click(screen.getByRole('button', { name: /تحديث/ }));
    expect(refetch).toHaveBeenCalled();
    expect(vi.mocked(adminApi.getMonitoringAlerts).mock.calls.length).toBe(calls + 1);
  });

  it('links to the offline center', async () => {
    render(<AdminMonitoringCenter />);
    await flush();
    expect(screen.getByRole('link', { name: /مركز الأوفلاين/ })).toHaveAttribute('href', '/offline');
  });
});

describe('AdminMonitoringCenter tabs', () => {
  it.each([
    ['صحة الخدمات', 'child-health'],
    ['سلامة البيانات', 'child-integrity'],
    ['طلبات الشبكة', 'child-network'],
    ['الأخطاء', 'child-errors'],
    ['الكونسول', 'child-console'],
  ])('opens the %s tab', async (label, child) => {
    const user = setupUser();
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: label }));
    expect(screen.getByText(child)).toBeInTheDocument();
  });

  it('shows the tools next to health', async () => {
    const user = setupUser();
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: 'صحة الخدمات' }));
    expect(screen.getByText('child-tools')).toBeInTheDocument();
  });
});

describe('AdminMonitoringCenter server tab', () => {
  const alert = (over: Record<string, unknown> = {}) => ({
    id: 'a1', title: 'معدل 5xx مرتفع', description: 'وصف', value: 7, threshold: 5, status: 'active', ...over,
  });

  it('shows the unavailable message when server diagnostics fail', async () => {
    const user = setupUser();
    vi.mocked(adminApi.getMonitoringAlerts).mockRejectedValue(new Error('x'));
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: 'الخادم والتنبيهات' }));
    expect(screen.getByText('سجل أحداث الخادم غير متاح حاليًا.')).toBeInTheDocument();
  });

  it('lists alerts with value and threshold, and acknowledges an active one', async () => {
    const user = setupUser();
    vi.mocked(adminApi.getMonitoringAlerts).mockImplementation(() => ok({ alerts: [alert(), alert({ id: 'a2', title: 'تنبيه قديم', status: 'resolved', value: 1 })] }) as never);
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: 'الخادم والتنبيهات' }));
    expect(screen.getByText('معدل 5xx مرتفع')).toBeInTheDocument();
    expect(screen.getByText(/الحالي: 7 \/ العتبة: 5/)).toBeInTheDocument();
    const ack = screen.getAllByRole('button', { name: /إقرار/ });
    expect(ack).toHaveLength(1);
    await user.click(ack[0]);
    expect(adminApi.acknowledgeMonitoringAlert).toHaveBeenCalledWith('a1');
    await waitFor(() => expect(vi.mocked(adminApi.getMonitoringAlerts).mock.calls.length).toBeGreaterThan(1));
  });

  it('shows the unavailable message when acknowledging fails', async () => {
    const user = setupUser();
    vi.mocked(adminApi.getMonitoringAlerts).mockImplementation(() => ok({ alerts: [alert()] }) as never);
    vi.mocked(adminApi.acknowledgeMonitoringAlert).mockRejectedValue(new Error('x'));
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: 'الخادم والتنبيهات' }));
    await user.click(screen.getByRole('button', { name: /إقرار/ }));
    expect(await screen.findByText('سجل أحداث الخادم غير متاح حاليًا.')).toBeInTheDocument();
  });

  it('shows the empty history message', async () => {
    const user = setupUser();
    render(<AdminMonitoringCenter />);
    await flush();
    await user.click(screen.getByRole('tab', { name: 'الخادم والتنبيهات' }));
    expect(screen.getByText(/لا توجد عينات مكتملة بعد/)).toBeInTheDocument();
  });
});
