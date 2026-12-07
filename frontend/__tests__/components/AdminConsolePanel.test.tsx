/**
 * AdminConsolePanel: command whitelist, masking, history, debug toggle.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminConsolePanel } from '@/components/admin/AdminConsolePanel';
import { useAuthStore } from '@/store/auth.store';

const h = vi.hoisted(() => ({
  fetch: vi.fn(), toastError: vi.fn(), requests: [] as unknown[], errors: [] as unknown[],
  cache: [] as unknown[], clear: vi.fn(), store: {} as Record<string, string>,
}));
vi.mock('@/lib/adminRouteFetch', () => ({ adminRouteFetch: (...a: unknown[]) => h.fetch(...a) }));
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => h.toastError(...a) } }));
vi.mock('@/lib/networkRequestMonitor', () => ({ getNetworkRequests: () => h.requests }));
vi.mock('@/lib/deviceErrorMonitor', () => ({ getDeviceErrorsAsync: () => Promise.resolve(h.errors) }));
vi.mock('@/lib/queryClient', () => ({ getQueryClient: () => ({ getQueryCache: () => ({ getAll: () => h.cache }), clear: h.clear }) }));
vi.mock('@/lib/browserStorage', () => ({
  safeStorageGet: (k: string) => h.store[k] ?? null,
  safeStorageSet: (k: string, v: string) => { h.store[k] = v; },
}));

const json = (body: unknown, ok = true, status = 200) => Promise.resolve({ ok, status, json: async () => body });
const run = async (user: ReturnType<typeof setupUser>, cmd: string) => {
  const box = screen.getByLabelText('أدخل أمر التشخيص');
  await user.clear(box);
  await user.type(box, cmd);
  await user.click(screen.getByRole('button', { name: /تنفيذ الأمر/ }));
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requests = []; h.errors = []; h.cache = []; h.store = {};
  h.fetch.mockImplementation(() => json({ enabled: false }));
  useAuthStore.setState({ isAuthenticated: true, user: { id: 'u1', role: 'ADMIN' }, accessToken: 'abcdefghijklmnop', csrfToken: 'xyz' } as never);
  document.cookie = 'csrfToken=csrfvalue123456; path=/';
});

describe('AdminConsolePanel basics', () => {
  it('shows the welcome text and a disabled run button when empty', () => {
    render(<AdminConsolePanel />);
    expect(screen.getByText('MarketPlat diagnostic console')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تنفيذ الأمر/ })).toBeDisabled();
  });

  it('quick buttons fill the input', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await user.click(screen.getByRole('button', { name: 'route' }));
    expect(screen.getByLabelText('أدخل أمر التشخيص')).toHaveValue('route');
  });

  it('runs help and clears the input', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'help');
    expect(await screen.findByText(/Commands:/)).toBeInTheDocument();
    expect(screen.getByLabelText('أدخل أمر التشخيص')).toHaveValue('');
  });

  it('runs on Enter but not Shift+Enter', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    const box = screen.getByLabelText('أدخل أمر التشخيص');
    await user.type(box, 'help{Shift>}{Enter}{/Shift}');
    expect(screen.queryByText(/Commands:/)).not.toBeInTheDocument();
    await user.type(box, '{Enter}');
    expect(await screen.findByText(/Commands:/)).toBeInTheDocument();
  });

  it('reports unknown commands', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'rm -rf');
    expect(await screen.findByText(/unknown command: "rm"/)).toBeInTheDocument();
  });

  it('clears the output', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'help');
    await screen.findByText(/Commands:/);
    await user.click(screen.getByRole('button', { name: 'مسح المخرجات' }));
    expect(screen.queryByText(/Commands:/)).not.toBeInTheDocument();
  });
});

describe('AdminConsolePanel commands', () => {
  it('masks the csrf cookie value', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'cookie csrf');
    expect(await screen.findByText(/csrfToken cookie: csrf…3456 \(len=15\)/)).toBeInTheDocument();
    expect(screen.queryByText(/csrfvalue123456/)).not.toBeInTheDocument();
  });

  it('lists cookie names without values', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'cookie');
    const out = await screen.findByText(/cookie names visible/);
    expect(out.textContent).toContain('csrfToken');
    expect(out.textContent).not.toContain('csrfvalue');
  });

  it('prints an auth summary with masked tokens', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'auth');
    const out = await screen.findByText(/isAuthenticated: true/);
    expect(out.textContent).toContain('userId: u1');
    expect(out.textContent).toContain('role: ADMIN');
    expect(out.textContent).toContain('abcd…mnop (len=16)');
    expect(out.textContent).not.toContain('abcdefghijklmnop');
  });

  it('masks auth token and csrf, and short values get dots', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'auth token');
    expect(await screen.findByText(/store.accessToken: abcd…mnop/)).toBeInTheDocument();
    await run(user, 'auth csrf');
    expect(await screen.findByText('store.csrfToken: xyz...')).toBeInTheDocument();
  });

  it('shows (empty) for a missing token', async () => {
    const user = setupUser();
    useAuthStore.setState({ accessToken: null } as never);
    render(<AdminConsolePanel />);
    await run(user, 'auth token');
    expect(await screen.findByText('store.accessToken: (empty)')).toBeInTheDocument();
  });

  it('summarises local network requests', async () => {
    const user = setupUser();
    h.requests = [
      { outcome: 'success', durationMs: 100 }, { outcome: 'http-error', durationMs: 300 }, { outcome: 'aborted', durationMs: 20 },
    ];
    render(<AdminConsolePanel />);
    await run(user, 'network summary');
    const out = await screen.findByText(/local requests: 3/);
    expect(out.textContent).toContain('HTTP/network failures: 1');
    expect(out.textContent).toContain('aborted: 1');
    expect(out.textContent).toContain('average duration: 140 ms');
  });

  it('shows n/a average with no requests', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'network summary');
    expect(await screen.findByText(/average duration: n\/a/)).toBeInTheDocument();
  });

  it('lists recent requests, limited to 10, and the empty case', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'network recent');
    expect(await screen.findByText(/No local requests recor/)).toBeInTheDocument();
    h.requests = Array.from({ length: 12 }, (_, i) => ({ startedAt: `t${i}`, method: 'GET', url: `/u${i}`, status: 200, outcome: 'success', durationMs: 5, pageRoute: '/p' }));
    await run(user, 'network recent');
    const outs = await screen.findAllByText(/\| GET \/u0/);
    expect(outs[0].textContent?.split('\n')).toHaveLength(10);
  });

  it('summarises and lists device errors', async () => {
    const user = setupUser();
    h.errors = [
      { severity: 'error', count: 2, title: 'Boom', route: '/a', occurredAt: 'o1' },
      { severity: 'warning', count: 1, title: 'Warn', route: '/b', occurredAt: 'o2' },
      { severity: 'network', count: 4, title: 'Net', route: '/c', occurredAt: 'o3' },
    ];
    render(<AdminConsolePanel />);
    await run(user, 'errors summary');
    const out = await screen.findByText(/local error records: 3/);
    expect(out.textContent).toContain('errors: 2');
    expect(out.textContent).toContain('warnings: 1');
    expect(out.textContent).toContain('network events: 4');
    await run(user, 'errors recent');
    expect(await screen.findByText(/o1 \| ERROR \| Boom \| \/a \| count=2/)).toBeInTheDocument();
  });

  it('shows the empty device error list', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'errors recent');
    expect(await screen.findByText('No local device errors recorded yet.')).toBeInTheDocument();
  });

  it('counts and lists cached queries and shows usage otherwise', async () => {
    const user = setupUser();
    h.cache = [{ state: { status: 'success' }, queryKey: ['a', 1] }, { state: { status: 'error' }, queryKey: ['b'] }];
    render(<AdminConsolePanel />);
    await run(user, 'query count');
    expect(await screen.findByText('cached queries: 2')).toBeInTheDocument();
    await run(user, 'query list');
    expect(await screen.findByText(/\[success\] \["a",1\]/)).toBeInTheDocument();
    await run(user, 'query nope');
    expect(await screen.findByText('usage: query count | query list')).toBeInTheDocument();
  });

  it('clears the query cache', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'clear-cache');
    expect(await screen.findByText('React Query cache cleared')).toBeInTheDocument();
    expect(h.clear).toHaveBeenCalled();
  });

  it('lists localStorage keys sorted', async () => {
    const user = setupUser();
    localStorage.setItem('zz', '1'); localStorage.setItem('aa', '1');
    render(<AdminConsolePanel />);
    await run(user, 'storage keys');
    const out = await screen.findByText(/localStorage \(/);
    expect(out.textContent!.indexOf('aa')).toBeLessThan(out.textContent!.indexOf('zz'));
    localStorage.clear();
  });

  it('reports service workers', async () => {
    const user = setupUser();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: vi.fn().mockResolvedValue([]) } });
    render(<AdminConsolePanel />);
    await run(user, 'sw');
    expect(await screen.findByText('no registrations')).toBeInTheDocument();
    (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockResolvedValue([{ scope: '/s', active: {}, waiting: null }]);
    await run(user, 'sw');
    expect(await screen.findByText(/scope: \/s/)).toBeInTheDocument();
  });

  it('prints route and online info', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'route');
    expect(await screen.findByText(/pathname: /)).toBeInTheDocument();
    await run(user, 'online');
    expect(await screen.findByText(/navigator.onLine: /)).toBeInTheDocument();
  });

  it('prints memory info or says it is unsupported', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'memory');
    expect(await screen.findAllByText(/./, { selector: 'pre' })).not.toHaveLength(0);
  });

  it('schedules a reload on reload', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'reload');
    expect(await screen.findByText('reloading...')).toBeInTheDocument();
  });
});

describe('AdminConsolePanel history', () => {
  it('stores history and recalls it with arrows', async () => {
    const user = setupUser();
    render(<AdminConsolePanel />);
    await run(user, 'help');
    await run(user, 'route');
    const box = screen.getByLabelText('أدخل أمر التشخيص');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box).toHaveValue('route');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box).toHaveValue('help');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box).toHaveValue('route');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box).toHaveValue('');
    expect(JSON.parse(h.store['admin:console:history'])).toEqual(['route', 'help']);
  });

  it('loads saved history and de-duplicates', async () => {
    const user = setupUser();
    h.store['admin:console:history'] = JSON.stringify(['help', 'route']);
    render(<AdminConsolePanel />);
    await run(user, 'route');
    expect(JSON.parse(h.store['admin:console:history'])).toEqual(['route', 'help']);
  });

  it('survives corrupt saved history', () => {
    h.store['admin:console:history'] = '{bad';
    render(<AdminConsolePanel />);
    expect(screen.getByLabelText('أدخل أمر التشخيص')).toBeInTheDocument();
  });
});

describe('AdminConsolePanel floating console toggle', () => {
  it('shows the enable label then the disable label when enabled', async () => {
    h.fetch.mockImplementation(() => json({ enabled: true }));
    render(<AdminConsolePanel />);
    expect(await screen.findByRole('button', { name: 'تعطيل الكونسول العائم' })).toBeInTheDocument();
  });

  it('posts to enable', async () => {
    const user = setupUser();
    h.fetch.mockImplementation((_u: string, opts?: { method?: string }) => json({ enabled: opts?.method === 'POST' }));
    render(<AdminConsolePanel />);
    await user.click(await screen.findByRole('button', { name: /تفعيل الكونسول العائم/ }));
    await waitFor(() => expect(h.fetch).toHaveBeenCalledWith('/api/admin/debug-toggle', { method: 'POST' }));
  });

  it('sends DELETE to disable', async () => {
    const user = setupUser();
    h.fetch.mockImplementation((_u: string, opts?: { method?: string }) => json({ enabled: !opts }));
    render(<AdminConsolePanel />);
    await user.click(await screen.findByRole('button', { name: 'تعطيل الكونسول العائم' }));
    await waitFor(() => expect(h.fetch).toHaveBeenCalledWith('/api/admin/debug-toggle', { method: 'DELETE' }));
  });

  it('shows a toast when the toggle is refused', async () => {
    const user = setupUser();
    h.fetch.mockImplementation((_u: string, opts?: { method?: string }) => opts ? json({ error: 'nope' }, false, 403) : json({ enabled: false }));
    render(<AdminConsolePanel />);
    await user.click(await screen.findByRole('button', { name: /تفعيل الكونسول العائم/ }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith('تعذر التبديل: nope'));
  });

  it('shows a toast when the toggle call throws', async () => {
    const user = setupUser();
    h.fetch.mockImplementation((_u: string, opts?: { method?: string }) => opts ? Promise.reject(new Error('down')) : json({ enabled: false }));
    render(<AdminConsolePanel />);
    await user.click(await screen.findByRole('button', { name: /تفعيل الكونسول العائم/ }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith('خطأ: down'));
  });
});
