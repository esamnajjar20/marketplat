/**
 * AdminHyperdrivePanel: status badges, readiness gating of the probe buttons,
 * settings save, probe run results and error mapping.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminHyperdrivePanel } from '@/components/admin/AdminHyperdrivePanel';
import { adminApi } from '@/api/admin.api';

const mockFetch = vi.fn();
vi.mock('@/lib/adminRouteFetch', () => ({ adminRouteFetch: (...a: unknown[]) => mockFetch(...a) }));
vi.mock('@/api/admin.api', () => ({
  adminApi: { getHyperdriveProbeSetting: vi.fn(), setHyperdriveProbeSetting: vi.fn() },
}));

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body });
const status = (over: Record<string, unknown> = {}) => ({
  configured: true, workerReachable: true, tokenAccepted: true, hyperdriveConfigured: true, directConfigured: true, host: 'db.example', ...over,
});
const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true, maxSamples: 3, cooldownSeconds: 10,
  limits: { maxSamples: { min: 1, max: 5 }, cooldownSeconds: { min: 4, max: 60 } }, ...over,
});
const summary = (over: Record<string, unknown> = {}) => ({
  attempts: 3, successes: 3, failures: 0, minMs: 10, medianMs: 12, maxMs: 20, avgMs: 14, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFetch.mockResolvedValue(resp(status()));
  vi.mocked(adminApi.getHyperdriveProbeSetting).mockResolvedValue({ data: { data: settings() } } as never);
  vi.mocked(adminApi.setHyperdriveProbeSetting).mockResolvedValue({ data: { data: settings({ enabled: false }) } } as never);
});

describe('AdminHyperdrivePanel status', () => {
  it('shows all four status badges and the host when configured', async () => {
    render(<AdminHyperdrivePanel />);
    expect(await screen.findByText('Worker يعمل')).toBeInTheDocument();
    expect(screen.getByText('التوكن مقبول')).toBeInTheDocument();
    expect(screen.getByText('Hyperdrive Binding')).toBeInTheDocument();
    expect(screen.getByText('اتصال مباشر (للمقارنة)')).toBeInTheDocument();
    expect(screen.getByText('db.example')).toBeInTheDocument();
  });

  it('shows the not-configured notice instead of badges', async () => {
    mockFetch.mockResolvedValue(resp(status({ configured: false })));
    render(<AdminHyperdrivePanel />);
    expect(await screen.findByText(/غير مُفعّل/)).toBeInTheDocument();
    expect(screen.queryByText('Worker يعمل')).not.toBeInTheDocument();
  });

  it.each([
    ['COOLDOWN', 'انتظر بضع ثوانٍ قبل الفحص التالي.'],
    ['CSRF_REJECTED', 'تم رفض الطلب لأسباب أمنية. أعد تحميل الصفحة.'],
    ['Forbidden', 'ليست لديك صلاحية.'],
    ['PROBE_DISABLED', 'الفحص معطّل من الإعدادات أدناه.'],
    ['NOPE', 'تعذّر جلب حالة Hyperdrive.'],
  ])('maps status error %s', async (code, message) => {
    mockFetch.mockResolvedValue(resp({ error: code }, false, 403));
    render(<AdminHyperdrivePanel />);
    expect(await screen.findByRole('status')).toHaveTextContent(message);
  });

  it('shows a connection message when the status call throws', async () => {
    mockFetch.mockRejectedValue(new Error('x'));
    render(<AdminHyperdrivePanel />);
    expect(await screen.findByText('تعذّر الاتصال بالخادم.')).toBeInTheDocument();
  });

  it('shows a message when the settings cannot be read', async () => {
    vi.mocked(adminApi.getHyperdriveProbeSetting).mockRejectedValue(new Error('x'));
    render(<AdminHyperdrivePanel />);
    expect(await screen.findByText('تعذّر جلب إعدادات الفحص.')).toBeInTheDocument();
  });

  it('refresh status reloads', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    await user.click(screen.getByRole('button', { name: /تحديث الحالة/ }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  });
});

describe('AdminHyperdrivePanel gating', () => {
  it('enables all probe buttons when ready', async () => {
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    expect(screen.getByRole('button', { name: /فحص Hyperdrive/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /فحص مباشر/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'مقارنة' })).toBeEnabled();
  });

  it('disables probes when the probe setting is off', async () => {
    vi.mocked(adminApi.getHyperdriveProbeSetting).mockResolvedValue({ data: { data: settings({ enabled: false }) } } as never);
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    expect(screen.getByRole('button', { name: /فحص Hyperdrive/ })).toBeDisabled();
  });

  it('disables probes when the token is rejected', async () => {
    mockFetch.mockResolvedValue(resp(status({ tokenAccepted: false })));
    render(<AdminHyperdrivePanel />);
    await screen.findByText('التوكن مقبول');
    expect(screen.getByRole('button', { name: /فحص Hyperdrive/ })).toBeDisabled();
  });

  it('disables direct and compare when no direct connection is configured', async () => {
    mockFetch.mockResolvedValue(resp(status({ directConfigured: false })));
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    expect(screen.getByRole('button', { name: /فحص Hyperdrive/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /فحص مباشر/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'مقارنة' })).toBeDisabled();
  });

  it('limits the sample choices to the server maximum', async () => {
    vi.mocked(adminApi.getHyperdriveProbeSetting).mockResolvedValue({ data: { data: settings({ maxSamples: 2 }) } } as never);
    render(<AdminHyperdrivePanel />);
    const select = await screen.findByLabelText('عدد العينات');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['1', '2']);
  });
});

describe('AdminHyperdrivePanel settings', () => {
  it('saves the enabled checkbox', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await user.click(await screen.findByRole('checkbox', { name: 'تفعيل الفحص' }));
    expect(adminApi.setHyperdriveProbeSetting).toHaveBeenCalledWith({ enabled: false });
  });

  it('saves the maximum samples and cooldown selects', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByRole('checkbox', { name: 'تفعيل الفحص' });
    await user.selectOptions(screen.getByLabelText('أقصى عدد عينات'), '5');
    expect(adminApi.setHyperdriveProbeSetting).toHaveBeenCalledWith({ maxSamples: 5 });
    await user.selectOptions(screen.getByLabelText('الفاصل بين الفحوص (ثانية)'), '30');
    expect(adminApi.setHyperdriveProbeSetting).toHaveBeenCalledWith({ cooldownSeconds: 30 });
  });

  it('shows a message when saving fails', async () => {
    const user = setupUser();
    vi.mocked(adminApi.setHyperdriveProbeSetting).mockRejectedValue(new Error('x'));
    render(<AdminHyperdrivePanel />);
    await user.click(await screen.findByRole('checkbox', { name: 'تفعيل الفحص' }));
    expect(await screen.findByText('تعذّر حفظ الإعدادات.')).toBeInTheDocument();
  });
});

describe('AdminHyperdrivePanel probe runs', () => {
  it('posts the chosen mode and sample count and renders both result cards', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    mockFetch.mockResolvedValueOnce(resp({
      ranAt: '2026-12-07T00:00:00.000Z',
      results: { hyperdrive: { samples: [{ ok: true }], summary: summary() }, direct: { samples: [{ ok: true }], summary: summary({ medianMs: 80 }) } },
    }));
    await user.click(screen.getByRole('button', { name: 'مقارنة' }));
    expect(await screen.findByText('Hyperdrive', { selector: 'h3' })).toBeInTheDocument();
    expect(screen.getByText('اتصال مباشر بـ Aiven')).toBeInTheDocument();
    expect(screen.getByText('80 ms')).toBeInTheDocument();
    const post = mockFetch.mock.calls.find((c) => (c[1] as { method?: string } | undefined)?.method === 'POST');
    expect(post?.[1]).toMatchObject({ body: { mode: 'compare', samples: 3 } });
    expect(screen.getByText('2026-12-07T00:00:00.000Z')).toBeInTheDocument();
  });

  it('shows deduplicated sample errors in a result card', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    mockFetch.mockResolvedValueOnce(resp({
      ranAt: 'now',
      results: { hyperdrive: { samples: [{ ok: false, error: 'TIMEOUT' }, { ok: false, error: 'TIMEOUT' }, { ok: false }], summary: summary({ successes: 0, minMs: null, medianMs: null, avgMs: null, maxMs: null }) } },
    }));
    await user.click(screen.getByRole('button', { name: /فحص Hyperdrive/ }));
    expect(await screen.findByText('TIMEOUT, UNKNOWN')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBe(4);
  });

  it('shows a mapped message when the probe fails', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    mockFetch.mockResolvedValueOnce(resp({ error: 'COOLDOWN' }, false, 429));
    await user.click(screen.getByRole('button', { name: /فحص Hyperdrive/ }));
    expect(await screen.findByText('انتظر بضع ثوانٍ قبل الفحص التالي.')).toBeInTheDocument();
  });

  it('shows the generic message for an unknown probe error', async () => {
    const user = setupUser();
    render(<AdminHyperdrivePanel />);
    await screen.findByText('Worker يعمل');
    mockFetch.mockResolvedValueOnce(resp(null, false, 500));
    await user.click(screen.getByRole('button', { name: /فحص Hyperdrive/ }));
    expect(await screen.findByText('فشل تنفيذ الفحص.')).toBeInTheDocument();
  });
});
