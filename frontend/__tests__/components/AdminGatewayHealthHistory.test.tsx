/**
 * AdminGatewayHealthHistory: load, error code mapping, window switch,
 * table formatting of null values, truncated notice and refresh.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminGatewayHealthHistory } from '@/components/admin/AdminGatewayHealthHistory';

const mockFetch = vi.fn();
vi.mock('@/lib/adminRouteFetch', () => ({ adminRouteFetch: (...a: unknown[]) => mockFetch(...a) }));

const row = (over: Record<string, unknown> = {}) => ({
  serverId: 'srv-1', serverUrl: 'https://a.example', samples: 96, coveragePct: 100, uptimePct: 99.5,
  p50Ms: 120, p95Ms: 340, errorRatePct: 0.5, maxFailures: 1, quarantinedSamples: 2,
  lastRecordedAt: 1700000000, lastHealthy: true, ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  ok: true, generatedAt: '2026-12-07T00:00:00.000Z', intervalSec: 900, retentionSec: 2592000, truncated: false,
  windows: { '24h': [row()], '7d': [row({ serverId: 'srv-7d', samples: 600 })] }, ...over,
});
const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  mockFetch.mockResolvedValue(resp(report()));
});

describe('AdminGatewayHealthHistory', () => {
  it('loads on mount and shows the 24h window by default', async () => {
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByText('srv-1')).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledWith('/api/admin/gateway/health-history');
    expect(screen.getByRole('button', { name: '24 ساعة' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '7 أيام' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders the metrics with units', async () => {
    render(<AdminGatewayHealthHistory />);
    await screen.findByText('srv-1');
    const cells = within(screen.getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('96');
    expect(cells[2]).toHaveTextContent('100%');
    expect(cells[3]).toHaveTextContent('99.5%');
    expect(cells[4]).toHaveTextContent('120 ms');
    expect(cells[5]).toHaveTextContent('340 ms');
    expect(cells[6]).toHaveTextContent('0.5%');
    expect(cells[7]).toHaveTextContent('2');
    expect(screen.getByText('https://a.example')).toBeInTheDocument();
  });

  it('shows a dash for missing metrics and "unknown" health', async () => {
    mockFetch.mockResolvedValue(resp(report({
      windows: { '24h': [row({ uptimePct: null, p50Ms: null, p95Ms: null, errorRatePct: null, lastHealthy: null, lastRecordedAt: 0 })], '7d': [] },
    })));
    render(<AdminGatewayHealthHistory />);
    await screen.findByText('srv-1');
    expect(screen.getByText('غير معروف')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(5);
  });

  it('shows "healthy" and "unreachable" badges', async () => {
    mockFetch.mockResolvedValue(resp(report({
      windows: { '24h': [row(), row({ serverId: 'srv-2', lastHealthy: false })], '7d': [] },
    })));
    render(<AdminGatewayHealthHistory />);
    await screen.findByText('srv-2');
    expect(screen.getByText('سليم')).toBeInTheDocument();
    expect(screen.getByText('متعذّر')).toBeInTheDocument();
  });

  it('switches to the 7 day window', async () => {
    const user = setupUser();
    render(<AdminGatewayHealthHistory />);
    await screen.findByText('srv-1');
    await user.click(screen.getByRole('button', { name: '7 أيام' }));
    expect(screen.getByText('srv-7d')).toBeInTheDocument();
    expect(screen.queryByText('srv-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '7 أيام' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the empty message for a window without samples', async () => {
    mockFetch.mockResolvedValue(resp(report({ windows: { '24h': [], '7d': [] } })));
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByText(/لا توجد عيّنات محفوظة/)).toBeInTheDocument();
  });

  it('warns when the log was truncated', async () => {
    mockFetch.mockResolvedValue(resp(report({ truncated: true })));
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByText(/تجاوز السجل حد القراءة/)).toBeInTheDocument();
  });

  it('does not warn when not truncated', async () => {
    render(<AdminGatewayHealthHistory />);
    await screen.findByText('srv-1');
    expect(screen.queryByText(/تجاوز السجل حد القراءة/)).not.toBeInTheDocument();
  });

  it.each([
    ['FORBIDDEN', 'ليست لديك صلاحية.'],
    ['GATEWAY_ADMIN_NOT_CONFIGURED', 'رمز إدارة البوابة غير مضبوط على Worker.'],
    ['GATEWAY_HEALTH_HISTORY_NOT_CONFIGURED', 'قاعدة D1 غير مربوطة بـ Worker.'],
    ['GATEWAY_HEALTH_HISTORY_READ_FAILED', 'تعذّرت قراءة سجل الصحة من D1.'],
    ['GATEWAY_WORKER_UNAVAILABLE', 'تعذّر الوصول إلى Worker البوابة.'],
    ['UNKNOWN_CODE', 'تعذّر جلب سجل الصحة.'],
  ])('maps error %s to an alert', async (code, message) => {
    mockFetch.mockResolvedValue(resp({ ok: false, error: code }, false, 500));
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows a generic alert when the body is not JSON', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error('x'); } });
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر جلب سجل الصحة.');
  });

  it('shows a connection alert when the request throws', async () => {
    mockFetch.mockRejectedValue(new Error('network'));
    render(<AdminGatewayHealthHistory />);
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر الاتصال بالخادم.');
  });

  it('refresh reloads and clears a previous error', async () => {
    const user = setupUser();
    mockFetch.mockResolvedValueOnce(resp({ ok: false, error: 'FORBIDDEN' }, false, 403));
    render(<AdminGatewayHealthHistory />);
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: /تحديث/ }));
    await screen.findByText('srv-1');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('disables refresh while loading', async () => {
    let resolve!: (v: unknown) => void;
    mockFetch.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<AdminGatewayHealthHistory />);
    expect(screen.getByRole('button', { name: /تحديث/ })).toBeDisabled();
    resolve(resp(report()));
    await waitFor(() => expect(screen.getByRole('button', { name: /تحديث/ })).toBeEnabled());
  });
});
