/**
 * AdminNetworkRequestsPanel: metrics, filters, selection, copy/download/clear.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminNetworkRequestsPanel } from '@/components/admin/AdminNetworkRequestsPanel';
import type { NetworkRequestRecord } from '@/lib/networkRequestMonitor';

const state = vi.hoisted(() => ({ rows: [] as unknown[], clear: vi.fn(), copy: vi.fn(), online: true }));
vi.mock('@/lib/networkRequestMonitor', async (orig) => {
  const actual = await orig<typeof import('@/lib/networkRequestMonitor')>();
  return { ...actual, getNetworkRequests: () => state.rows, clearNetworkRequests: () => { state.clear(); state.rows = []; } };
});
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => state.online }));
vi.mock('@/lib/copyToClipboard', () => ({ copyToClipboard: (t: string) => state.copy(t) }));

const row = (over: Partial<NetworkRequestRecord> = {}): NetworkRequestRecord => ({
  id: 'r1', kind: 'fetch', method: 'GET', url: '/api/v1/stores', pageRoute: '/stores', status: 200, statusText: 'OK',
  outcome: 'success', startedAt: '2026-12-07T00:00:00.000Z', durationMs: 120, ...over,
} as NetworkRequestRecord);

beforeEach(() => {
  vi.clearAllMocks();
  state.online = true;
  state.copy.mockResolvedValue(true);
  state.rows = [
    row(),
    row({ id: 'r2', method: 'POST', url: '/api/v1/orders', pageRoute: '/orders', status: 500, outcome: 'http-error', durationMs: 300, kind: 'xhr' }),
    row({ id: 'r3', url: '/api/v1/me', pageRoute: '/orders', status: 404, outcome: 'http-error', durationMs: 50 }),
    row({ id: 'r4', url: '/api/v1/x', pageRoute: '/stores', status: 0, outcome: 'network-error', error: 'Failed to fetch', durationMs: 10 }),
    row({ id: 'r5', url: '/api/v1/y', pageRoute: '/stores', status: 0, outcome: 'aborted', durationMs: 5 }),
  ];
});

describe('AdminNetworkRequestsPanel', () => {
  it('shows the online badge and totals', () => {
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getByText('الجهاز متصل')).toBeInTheDocument();
    expect(screen.getByText('يعرض 5 من أصل 5 طلب', { exact: false })).toBeInTheDocument();
  });

  it('shows the offline badge', () => {
    state.online = false;
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getByText('الجهاز غير متصل')).toBeInTheDocument();
  });

  it('shows the empty state with no records', () => {
    state.rows = [];
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getByText('لا توجد طلبات مطابقة')).toBeInTheDocument();
    expect(screen.getByText('لا توجد بيانات كافية بعد.')).toBeInTheDocument();
    expect(screen.queryByText('تفاصيل الطلب المحدد')).not.toBeInTheDocument();
  });

  it('counts failures as http-error plus network-error', () => {
    render(<AdminNetworkRequestsPanel />);
    const card = screen.getByText('طلبات فاشلة').closest('div')!.parentElement!;
    expect(within(card).getByText('3')).toBeInTheDocument();
  });

  it('renders every outcome label in the log', () => {
    render(<AdminNetworkRequestsPanel />);
    const log = screen.getByText('سجل الطلبات').closest('section')!;
    expect(within(log).getByText('200 · ناجح')).toBeInTheDocument();
    expect(within(log).getByText('500 · خطأ HTTP')).toBeInTheDocument();
    expect(within(log).getByText('فشل اتصال')).toBeInTheDocument();
    expect(within(log).getByText('ملغى')).toBeInTheDocument();
  });

  it('shows the first row in the details by default and switches on click', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getByText(/معرّف محلي: r1/)).toBeInTheDocument();
    await user.click(screen.getByText('/api/v1/orders'));
    expect(screen.getByText(/معرّف محلي: r2/)).toBeInTheDocument();
  });

  it('filters by search text', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.type(screen.getByPlaceholderText(/ابحث بالمسار/), 'orders');
    expect(screen.getByText('يعرض 2 من أصل 5 طلب', { exact: false })).toBeInTheDocument();
  });

  it('filters by outcome, method, kind, route and status group', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    const count = (n: number) => expect(screen.getByText(`يعرض ${n} من أصل 5 طلب`, { exact: false })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('النتيجة'), 'http-error');
    count(2);
    await user.selectOptions(screen.getByLabelText('الطريقة'), 'POST');
    count(1);
    await user.selectOptions(screen.getByLabelText('النتيجة'), 'all');
    await user.selectOptions(screen.getByLabelText('الطريقة'), 'all');
    await user.selectOptions(screen.getByLabelText('المصدر'), 'xhr');
    count(1);
    await user.selectOptions(screen.getByLabelText('المصدر'), 'all');
    await user.selectOptions(screen.getByLabelText('صفحة المصدر'), '/orders');
    count(2);
    await user.selectOptions(screen.getByLabelText('صفحة المصدر'), 'all');
    await user.selectOptions(screen.getByLabelText('فئة HTTP'), '4xx');
    count(1);
    await user.selectOptions(screen.getByLabelText('فئة HTTP'), '5xx');
    count(1);
    await user.selectOptions(screen.getByLabelText('فئة HTTP'), 'no-response');
    count(2);
  });

  it('shows failures only', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByLabelText('الفاشلة فقط'));
    expect(screen.getByText('يعرض 4 من أصل 5 طلب', { exact: false })).toBeInTheDocument();
  });

  it('shows an empty log when filters match nothing', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.type(screen.getByPlaceholderText(/ابحث بالمسار/), 'zzzz');
    expect(screen.getByText('لا توجد طلبات مطابقة')).toBeInTheDocument();
  });

  it('copies the full report and confirms with a label', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByRole('button', { name: /نسخ التقرير/ }));
    const text = state.copy.mock.calls[0][0] as string;
    expect(JSON.parse(text).count).toBe(5);
    expect(await screen.findByText('تم النسخ')).toBeInTheDocument();
  });

  it('copies only the selected request', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByRole('button', { name: /نسخ هذا الطلب/ }));
    expect(JSON.parse(state.copy.mock.calls[0][0] as string).count).toBe(1);
  });

  it('falls back to a prompt when copying fails', async () => {
    const user = setupUser();
    state.copy.mockResolvedValue(false);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByRole('button', { name: /نسخ التقرير/ }));
    expect(prompt).toHaveBeenCalled();
    prompt.mockRestore();
  });

  it('downloads a JSON file', async () => {
    const user = setupUser();
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByRole('button', { name: /تنزيل JSON/ }));
    expect(create).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('asks for confirmation before clearing, then clears', async () => {
    const user = setupUser();
    render(<AdminNetworkRequestsPanel />);
    await user.click(screen.getByRole('button', { name: /مسح السجل/ }));
    expect(state.clear).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'مسح السجل' }));
    expect(state.clear).toHaveBeenCalled();
    expect(screen.getByText('لا توجد طلبات مطابقة')).toBeInTheDocument();
  });

  it('reloads when the monitor event fires', () => {
    state.rows = [];
    render(<AdminNetworkRequestsPanel />);
    state.rows = [row()];
    act(() => { window.dispatchEvent(new Event('marketplat:network-requests-updated')); });
    expect(screen.getByText('يعرض 1 من أصل 1 طلب', { exact: false })).toBeInTheDocument();
  });

  it('summarises requests per page route', () => {
    render(<AdminNetworkRequestsPanel />);
    const summary = screen.getByText('ملخص الطلبات حسب الصفحة').closest('section')!;
    expect(within(summary).getByText('/stores')).toBeInTheDocument();
    expect(within(summary).getByText('/orders')).toBeInTheDocument();
  });

  it('formats response sizes', () => {
    state.rows = [row({ responseBytes: 500 } as never), row({ id: 'b', responseBytes: 2048 } as never), row({ id: 'c', responseBytes: 3 * 1024 * 1024 } as never)];
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getAllByText('500 بايت').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2.0 KB').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3.00 MB').length).toBeGreaterThan(0);
  });

  it('computes the cache hit rate', () => {
    state.rows = [row({ cacheStatus: 'HIT' } as never), row({ id: 'b', cacheStatus: 'MISS' } as never)];
    render(<AdminNetworkRequestsPanel />);
    expect(screen.getByText('50.0%')).toBeInTheDocument();
  });
});
