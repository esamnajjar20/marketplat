/**
 * AdminInfrastructureGateway: registry load and error mapping, add/toggle/remove
 * for backend, frontend and Go targets with their validation rules, Go share
 * redistribution, save (checks, conflict, replica notices), health probes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminInfrastructureGateway } from '@/components/admin/AdminInfrastructureGateway';
import { useAuthStore } from '@/store/auth.store';

const f = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/lib/adminRouteFetch', () => ({ adminRouteFetch: (...a: unknown[]) => f.fetch(...a) }));
vi.mock('@/components/admin/AdminHyperdrivePanel', () => ({ AdminHyperdrivePanel: () => <div>hyperdrive-panel</div> }));
vi.mock('@/components/admin/AdminGatewayHealthHistory', () => ({ AdminGatewayHealthHistory: () => <div>health-history</div> }));
vi.mock('@/components/admin/AdminPageShell', () => ({
  AdminPageShell: ({ title, actions, children }: { title: string; actions: React.ReactNode; children: React.ReactNode }) => (
    <div><h1>{title}</h1><div>{actions}</div>{children}</div>
  ),
}));

const be = (id: string, over: Record<string, unknown> = {}) => ({ id, url: `https://${id}.example.com`, weight: 100, priority: 100, timeoutMs: 20000, enabled: true, ...over });
const fe = (id: string, over: Record<string, unknown> = {}) => ({ ...be(id), buildId: 'b1', releasePath: '/build-id.json', healthPath: '/build-id.json', ...over });
const go = (id: string, over: Record<string, unknown> = {}) => ({
  ...be(id), serviceKey: 'analytics', routePrefix: '/internal/analytics', upstreamPrefix: '/internal/analytics',
  manualSharePercent: 100, healthPath: '/healthz', timeoutMs: 540000, ...over,
});
const registry = (over: Record<string, unknown> = {}, reg: Record<string, unknown> = {}) => ({
  ok: true, source: 'durable-object', coordinatorStatus: 'available',
  registry: { version: 3, updatedAt: '2026-12-07T00:00:00.000Z', backend: { strategy: 'w', servers: [be('b-1'), be('b-2')] },
    frontend: { strategy: 'w', servers: [fe('f-1')] }, go: { strategy: 'w', servers: [go('g-1')], adaptive: { enabled: true, sensitivity: 65 } }, ...reg },
  localHealth: [], ...over,
});
const res = (body: unknown, ok = true, status = 200) => Promise.resolve({ ok, status, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ accessToken: 'tok' } as never);
  f.fetch.mockImplementation(() => res(registry()));
});

const ready = async () => { render(<AdminInfrastructureGateway />); await screen.findByText('b-1'); };
const type = async (user: ReturnType<typeof setupUser>, ph: string, v: string, idx = 0) => {
  const el = screen.getAllByPlaceholderText(ph)[idx];
  await user.clear(el);
  await user.type(el, v);
};
const alertText = () => screen.getByRole('alert').textContent;

describe('AdminInfrastructureGateway load', () => {
  it('requests the registry with refresh and the bearer token', async () => {
    await ready();
    expect(f.fetch).toHaveBeenCalledWith('/api/admin/gateway/registry?refresh=1', { headers: { authorization: 'Bearer tok' } });
    expect(screen.getByText('hyperdrive-panel')).toBeInTheDocument();
    expect(screen.getByText('health-history')).toBeInTheDocument();
  });

  it('sends no authorization header without a token', async () => {
    useAuthStore.setState({ accessToken: null } as never);
    await ready();
    expect(f.fetch.mock.calls[0][1]).toEqual({ headers: {} });
  });

  it.each([
    ['GATEWAY_ADMIN_TOKEN_NOT_CONFIGURED_ON_FRONTEND', 500, /GATEWAY_ADMIN_TOKEN في بيئة Worker الخاصة بالواجهة/],
    ['GATEWAY_ADMIN_NOT_CONFIGURED', 500, /API Worker/],
    ['GATEWAY_STORAGE_NOT_CONFIGURED', 500, /Durable Object/],
    ['GATEWAY_WORKER_UNAVAILABLE', 500, /API_WORKER/],
    ['FORBIDDEN', 403, /انتهت صلاحية جلسة الإدارة/],
    ['X', 503, /\(503\)/],
    ['X', 502, /\(502\)/],
    [undefined, 418, /\(418\)/],
  ])('maps registry error %s %s', async (error, status, text) => {
    f.fetch.mockImplementation(() => res({ ok: false, error }, false, status as number));
    render(<AdminInfrastructureGateway />);
    expect(await screen.findByRole('alert')).toHaveTextContent(text as RegExp);
  });

  it('shows the payload message for an unknown error', async () => {
    f.fetch.mockImplementation(() => res({ message: 'custom msg' }, false, 500));
    render(<AdminInfrastructureGateway />);
    expect(await screen.findByRole('alert')).toHaveTextContent('custom msg');
  });

  it('shows a generic error when the fetch throws', async () => {
    f.fetch.mockImplementation(() => Promise.reject(new Error('net down')));
    render(<AdminInfrastructureGateway />);
    expect(await screen.findByRole('alert')).toHaveTextContent('net down');
  });

  it('lists backend, frontend and Go targets', async () => {
    await ready();
    expect(screen.getByText('b-2')).toBeInTheDocument();
    expect(screen.getByText('f-1')).toBeInTheDocument();
    expect(screen.getByText('g-1')).toBeInTheDocument();
  });

  it('keeps save disabled until something changes', async () => {
    await ready();
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeDisabled();
  });
});

describe('AdminInfrastructureGateway backend servers', () => {
  it('adds a server and normalises the url to its origin', async () => {
    const user = setupUser();
    await ready();
    await type(user, 'backend-2', 'new-1');
    await type(user, 'https://api-secondary.example.com', 'https://new.example.com');
    await user.click(screen.getByRole('button', { name: 'إضافة', exact: true } as never));
    expect(await screen.findByText('new-1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeEnabled();
  });

  it.each([
    ['-bad id', 'https://x.example.com', /معرّف السيرفر يجب/],
    ['b-1', 'https://x.example.com', /يوجد سيرفر بهذا المعرّف/],
    ['ok', 'http://x.example.com', /رابط HTTPS أساسيًا/],
    ['ok', 'https://x.example.com/path', /رابط HTTPS أساسيًا/],
    ['ok', 'https://u:p@x.example.com', /رابط HTTPS أساسيًا/],
    ['ok', 'nonsense', /رابط HTTPS أساسيًا/],
  ])('rejects id %s url %s', async (id, url, msg) => {
    const user = setupUser();
    await ready();
    await type(user, 'backend-2', id);
    await type(user, 'https://api-secondary.example.com', url);
    await user.click(screen.getByRole('button', { name: 'إضافة' }));
    expect(screen.getByRole('alert')).toHaveTextContent(msg as RegExp);
  });

  it('refuses to disable or remove the last enabled backend', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { backend: { strategy: 'w', servers: [be('only')] } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('only');
    await user.click(screen.getAllByRole('button', { name: 'تعطيل' })[0]);
    expect(alertText()).toMatch(/سيرفر Backend واحد مفعّلًا/);
    await user.click(screen.getByRole('button', { name: 'إزالة only' }));
    expect(alertText()).toMatch(/آخر سيرفر مفعّل/);
  });

  it('disables and removes a backend when another stays enabled', async () => {
    const user = setupUser();
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'تعطيل' })[0]);
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'إزالة b-1' }));
    expect(screen.queryByText('b-1')).not.toBeInTheDocument();
  });

  it('edits the weight of a server', async () => {
    await ready();
    fireEvent.change(screen.getByLabelText('وزن b-1'), { target: { value: '250' } });
    expect(screen.getByLabelText('وزن b-1')).toHaveValue(250);
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeEnabled();
  });
});

describe('AdminInfrastructureGateway frontend servers', () => {
  it('adds a frontend with the same build id', async () => {
    const user = setupUser();
    await ready();
    await type(user, 'frontend-2', 'f-2');
    await type(user, 'https://app-secondary.example.com', 'https://f2.example.com');
    await type(user, 'a1b2c3d4-179...', 'b1');
    await user.click(screen.getByRole('button', { name: 'إضافة Frontend' }));
    expect(await screen.findByText('f-2')).toBeInTheDocument();
  });

  it('rejects a different build id while another origin is enabled', async () => {
    const user = setupUser();
    await ready();
    await type(user, 'frontend-2', 'f-2');
    await type(user, 'https://app-secondary.example.com', 'https://f2.example.com');
    await type(user, 'a1b2c3d4-179...', 'other');
    await user.click(screen.getByRole('button', { name: 'إضافة Frontend' }));
    expect(alertText()).toMatch(/تتطابق Build ID/);
  });

  it.each([
    ['', 'https://x.example.com', 'b1', /معرّف Frontend/],
    ['f-1', 'https://x.example.com', 'b1', /أصل Frontend بهذا المعرّف/],
    ['ok', 'http://x', 'b1', /رابط HTTPS أساسيًا للواجهة/],
    ['ok', 'https://x.example.com', '', /Build ID مطابقًا/],
  ])('rejects frontend id "%s"', async (id, url, build, msg) => {
    const user = setupUser();
    await ready();
    if (id) await type(user, 'frontend-2', id);
    await type(user, 'https://app-secondary.example.com', url);
    if (build) await type(user, 'a1b2c3d4-179...', build);
    await user.click(screen.getByRole('button', { name: 'إضافة Frontend' }));
    expect(alertText()).toMatch(msg as RegExp);
  });

  it('refuses to enable a frontend with a different build', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { frontend: { strategy: 'w', servers: [fe('f-1'), fe('f-old', { buildId: 'old', enabled: false })] } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('f-old');
    await user.click(screen.getByRole('button', { name: 'تفعيل' }));
    expect(alertText()).toMatch(/وحّد Build ID/);
  });

  it('removes a frontend', async () => {
    const user = setupUser();
    await ready();
    await user.click(screen.getByRole('button', { name: 'إزالة Frontend f-1' }));
    expect(screen.queryByText('f-1')).not.toBeInTheDocument();
  });
});

describe('AdminInfrastructureGateway Go targets', () => {
  const fillGo = async (user: ReturnType<typeof setupUser>, id: string, key: string, url = 'https://go2.example.com') => {
    await type(user, 'analytics-render-1', id);
    await type(user, 'analytics', key);
    await type(user, 'https://go-analytics.onrender.com', url);
  };

  it('adds a replica of an existing service and redistributes the tier shares to 100', async () => {
    const user = setupUser();
    await ready();
    await fillGo(user, 'g-2', 'analytics');
    const weight = screen.getAllByLabelText(/الحصة الابتدائية/)[0];
    await user.clear(weight);
    await user.type(weight, '40');
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(await screen.findByText('g-2')).toBeInTheDocument();
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-2')).toHaveValue(40);
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-1')).toHaveValue(60);
  });

  it('gives a new service the full share', async () => {
    const user = setupUser();
    await ready();
    await type(user, '/internal/analytics', '/internal/notify', 0);
    await type(user, '/internal/analytics', '/internal/notify', 1);
    await fillGo(user, 'n-1', 'notifications');
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(await screen.findByLabelText('الحصة اليدوية لنسخة Go n-1')).toHaveValue(100);
  });

  it.each([
    ['bad id!', 'analytics', 'https://x.example.com', /معرّف نسخة Go/],
    ['ok', 'Bad Key', 'https://x.example.com', /lowercase/],
    ['g-1', 'analytics', 'https://x.example.com', /هدف Go بهذا المعرّف/],
    ['ok', 'analytics', 'http://x.example.com', /رابط HTTPS أساسيًا لخدمة Go/],
  ])('rejects go id %s key %s', async (id, key, url, msg) => {
    const user = setupUser();
    await ready();
    await type(user, 'analytics-render-1', id);
    await type(user, 'analytics', key);
    await type(user, 'https://go-analytics.onrender.com', url);
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(alertText()).toMatch(msg as RegExp);
  });

  it('rejects unsafe route prefixes', async () => {
    const user = setupUser();
    await ready();
    await fillGo(user, 'g-2', 'other');
    await type(user, '/internal/analytics', '/public/x', 0);
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(alertText()).toMatch(/مسارات Go يجب أن تكون آمنة/);
  });

  it('rejects a route already owned by another service', async () => {
    const user = setupUser();
    await ready();
    await fillGo(user, 'g-2', 'other');
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(alertText()).toMatch(/مسار الخدمة مستخدم بالفعل بواسطة analytics/);
  });

  it('rejects different prefixes for replicas of one service', async () => {
    const user = setupUser();
    await ready();
    await fillGo(user, 'g-2', 'analytics');
    await type(user, '/internal/analytics', '/internal/other', 1);
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(alertText()).toMatch(/Route Prefix وUpstream Prefix نفسيهما/);
  });

  it('rejects a new share that leaves no room in the tier', async () => {
    const user = setupUser();
    await ready();
    await fillGo(user, 'g-2', 'analytics');
    await user.click(screen.getByRole('button', { name: 'إضافة هدف Go' }));
    expect(alertText()).toMatch(/اترك 0.1% على الأقل/);
  });

  it('keeps shares at 100 when a manual share changes', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { go: { strategy: 'w', servers: [go('g-1', { manualSharePercent: 50 }), go('g-2', { manualSharePercent: 50 })], adaptive: { enabled: true, sensitivity: 65 } } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('g-2');
    fireEvent.change(screen.getByLabelText('الحصة اليدوية لنسخة Go g-1'), { target: { value: '70' } });
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-1')).toHaveValue(70);
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-2')).toHaveValue(30);
    void user;
  });

  it('gives the remaining replica 100 after removing one', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { go: { strategy: 'w', servers: [go('g-1', { manualSharePercent: 50 }), go('g-2', { manualSharePercent: 50 })], adaptive: { enabled: true, sensitivity: 65 } } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('g-2');
    await user.click(screen.getByRole('button', { name: 'إزالة Go target g-2' }));
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-1')).toHaveValue(100);
  });

  it('splits both tiers to 100 when a replica moves to another priority', async () => {
    f.fetch.mockImplementation(() => res(registry({}, { go: { strategy: 'w', servers: [go('g-1', { manualSharePercent: 50 }), go('g-2', { manualSharePercent: 50 })], adaptive: { enabled: true, sensitivity: 65 } } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('g-2');
    fireEvent.change(screen.getByLabelText('أولوية Go g-2'), { target: { value: '200' } });
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-1')).toHaveValue(100);
    expect(screen.getByLabelText('الحصة اليدوية لنسخة Go g-2')).toHaveValue(100);
  });

  it('toggles a Go target', async () => {
    const user = setupUser();
    await ready();
    const toggles = screen.getAllByRole('button', { name: 'تعطيل' });
    await user.click(toggles[toggles.length - 1]);
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeEnabled();
  });
});

describe('AdminInfrastructureGateway save', () => {
  const dirty = async (user: ReturnType<typeof setupUser>) => {
    await ready();
    await user.click(screen.getByRole('button', { name: 'إزالة b-2' }));
  };
  const put = () => f.fetch.mock.calls.find((c) => (c[1] as { method?: string })?.method === 'PUT');

  it('saves with the loaded version and shows the synced notice', async () => {
    const user = setupUser();
    await dirty(user);
    f.fetch.mockImplementationOnce(() => res(registry({ replicaStatus: 'synced' }, { version: 4, backend: { strategy: 'w', servers: [be('b-1')] } })));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    await waitFor(() => expect(put()).toBeTruthy());
    expect((put()![1] as { body: { version: number } }).body.version).toBe(3);
    expect(await screen.findByRole('status')).toHaveTextContent('تم حفظ سجل السيرفرات ومزامنة النسخ الاحتياطية (synced)');
  });

  it('warns when replica sync is partial', async () => {
    const user = setupUser();
    await dirty(user);
    f.fetch.mockImplementationOnce(() => res(registry({ replicaStatus: 'partial:1/2' }, { version: 4, backend: { strategy: 'w', servers: [be('b-1')] } })));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(/مزامنة النسخ الاحتياطية غير مكتملة \(partial:1\/2\)/);
  });

  it('explains a version conflict', async () => {
    const user = setupUser();
    await dirty(user);
    f.fetch.mockImplementationOnce(() => res({ error: 'REGISTRY_VERSION_CONFLICT' }, false, 409));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/تغيّر سجل السيرفرات من جلسة أخرى/);
  });

  it('shows the server message on other save failures', async () => {
    const user = setupUser();
    await dirty(user);
    f.fetch.mockImplementationOnce(() => res({ message: 'rejected by worker' }, false, 400));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('rejected by worker');
  });

  it('blocks saving when two enabled frontends have different builds', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { frontend: { strategy: 'w', servers: [fe('f-1'), fe('f-2', { buildId: 'b2' })] } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('f-2');
    await user.click(screen.getByRole('button', { name: 'إزالة b-2' }));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Build ID واحدًا/);
    expect(put()).toBeUndefined();
  });

  it('blocks saving a weight outside 1-1000', async () => {
    const user = setupUser();
    await ready();
    fireEvent.change(screen.getByLabelText('وزن b-1'), { target: { value: '5000' } });
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/أوزان Backend/);
    expect(put()).toBeUndefined();
  });

  it('blocks saving when Go shares do not total 100', async () => {
    const user = setupUser();
    f.fetch.mockImplementation(() => res(registry({}, { go: { strategy: 'w', servers: [go('g-1', { manualSharePercent: 30 })], adaptive: { enabled: true, sensitivity: 65 } } })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('g-1');
    await user.click(screen.getByRole('button', { name: 'إزالة b-2' }));
    await user.click(screen.getByRole('button', { name: /حفظ التغييرات/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/مجموع الحصص اليدوية/);
  });

  it('is read-only when the registry is a fallback copy', async () => {
    f.fetch.mockImplementation(() => res(registry({ source: 'env-fallback', coordinatorStatus: 'unavailable' })));
    render(<AdminInfrastructureGateway />);
    await screen.findByText('b-1');
    expect(screen.getByRole('button', { name: /حفظ التغييرات/ })).toBeDisabled();
  });
});

describe('AdminInfrastructureGateway health check', () => {
  it('probes every target in batches of 8 and reports success', async () => {
    const user = setupUser();
    const many = Array.from({ length: 9 }, (_, i) => be(`bk-${i}`));
    f.fetch.mockImplementation((_u: string, opts?: { method?: string; body?: { targetIds?: { id: string }[] } }) => {
      if (opts?.method === 'POST') {
        return res({ ok: true, checkedAt: '2026-12-07T00:00:00.000Z', scope: 's', results: (opts.body!.targetIds ?? []).map((t) => ({ id: t.id, kind: 'backend', enabled: true, healthy: true, status: 200, durationMs: 10, detail: 'ok' })) });
      }
      return res(registry({}, { backend: { strategy: 'w', servers: many } }));
    });
    render(<AdminInfrastructureGateway />);
    await screen.findByText('bk-0');
    await user.click(screen.getByRole('button', { name: /فحص الصحة الآن/ }));
    expect(await screen.findByText('اكتمل فحص جميع مجموعات السيرفرات دون أخطاء.')).toBeInTheDocument();
    const posts = f.fetch.mock.calls.filter((c) => (c[1] as { method?: string })?.method === 'POST');
    expect(posts).toHaveLength(Math.ceil(11 / 8));
  });

  it('reports servers needing review', async () => {
    const user = setupUser();
    f.fetch.mockImplementation((_u: string, opts?: { method?: string }) => opts?.method === 'POST'
      ? res({ ok: true, checkedAt: 'x', scope: 's', results: [{ id: 'b-1', kind: 'backend', enabled: true, healthy: false, status: 500, durationMs: 10, detail: 'down' }] })
      : res(registry()));
    await ready();
    await user.click(screen.getByRole('button', { name: /فحص الصحة الآن/ }));
    expect(await screen.findByText(/يحتاج إلى مراجعة/)).toBeInTheDocument();
  });

  it('shows an error when a probe batch fails', async () => {
    const user = setupUser();
    f.fetch.mockImplementation((_u: string, opts?: { method?: string }) => opts?.method === 'POST' ? res({ error: 'PROBE_BROKE' }, false, 500) : res(registry()));
    await ready();
    await user.click(screen.getByRole('button', { name: /فحص الصحة الآن/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('PROBE_BROKE');
  });

  it('disables probing and refresh while there are unsaved changes', async () => {
    const user = setupUser();
    await ready();
    await user.click(screen.getByRole('button', { name: 'إزالة b-2' }));
    expect(screen.getByRole('button', { name: /فحص الصحة الآن/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /تحديث/ })).toBeDisabled();
  });
});
