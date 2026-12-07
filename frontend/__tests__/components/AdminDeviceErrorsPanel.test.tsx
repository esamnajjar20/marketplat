/**
 * AdminDeviceErrorsPanel: metrics, grouping, filters, details, reproduce mode, copy/download/clear.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminDeviceErrorsPanel } from '@/components/admin/AdminDeviceErrorsPanel';

const h = vi.hoisted(() => ({
  rows: [] as unknown[], clear: vi.fn(), copy: vi.fn(), setRepro: vi.fn(), repro: false,
}));
vi.mock('@/lib/deviceErrorMonitor', () => ({
  DEVICE_ERRORS_EVENT: 'marketplat:device-errors',
  getDeviceErrors: () => h.rows,
  getDeviceErrorsAsync: () => Promise.resolve(h.rows),
  clearDeviceErrors: () => { h.clear(); h.rows = []; },
  isReproduceMode: () => h.repro,
  setReproduceMode: (v: boolean) => { h.repro = v; h.setRepro(v); },
}));
vi.mock('@/lib/copyToClipboard', () => ({ copyToClipboard: (t: string) => h.copy(t) }));

const now = () => new Date().toISOString();
const rec = (over: Record<string, unknown> = {}) => ({
  id: 'e1', title: 'TypeError boom', message: 'x is undefined', category: 'runtime', severity: 'error', route: '/home',
  source: 'app.js:1', count: 1, fingerprint: 'fp1', occurredAt: now(), online: true, userAgent: 'UA/1', ...over,
});
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  vi.clearAllMocks();
  h.repro = false;
  h.copy.mockResolvedValue(true);
  h.rows = [
    rec(),
    rec({ id: 'e2', title: 'Hydration mismatch', category: 'hydration', severity: 'error', route: '/home', fingerprint: 'fp2', count: 2 }),
    rec({ id: 'e3', title: 'Server 500', message: 'GET /api failed', category: 'http-server', severity: 'network', route: '/orders', fingerprint: 'fp3' }),
    rec({ id: 'e4', title: 'TypeError boom', category: 'runtime', severity: 'error', route: '/home', fingerprint: 'fp1', count: 3, occurredAt: new Date(Date.now() - 60_000).toISOString() }),
  ];
});

describe('AdminDeviceErrorsPanel', () => {
  it('shows metric totals', async () => {
    render(<AdminDeviceErrorsPanel />);
    await flush();
    const metric = (t: string) => screen.getAllByText(t)[0].parentElement!;
    expect(within(metric('سجلات الأخطاء')).getByText('4')).toBeInTheDocument();
    expect(within(metric('أحداث أخطاء')).getByText('6')).toBeInTheDocument();
    expect(within(metric('أحداث الشبكة')).getByText('1')).toBeInTheDocument();
    expect(within(metric('Hydration')).getByText('2')).toBeInTheDocument();
  });

  it('groups repeated errors by fingerprint and route', async () => {
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByText('الأحداث المسجلة').parentElement).toHaveTextContent('(3)');
    expect(screen.getByText('4 مرة')).toBeInTheDocument();
  });

  it('shows every record when grouping is off', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByLabelText(/تجميع المتكرر/));
    expect(screen.getByText('الأحداث المسجلة').parentElement).toHaveTextContent('(4)');
  });

  it('shows the empty states', async () => {
    h.rows = [];
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByText('لا توجد أحداث مطابقة')).toBeInTheDocument();
    expect(screen.getByText('اختر حدثًا من القائمة لعرض التفاصيل.')).toBeInTheDocument();
  });

  it('shows details of the first event and switches on click', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByText('Server 500'));
    const details = screen.getByText('تفاصيل الحدث').closest('section')!;
    expect(within(details).getByText('Server 500')).toBeInTheDocument();
    expect(within(details).getByText('خطأ من الخادم (HTTP 5xx)')).toBeInTheDocument();
    expect(within(details).getByText('شبكة')).toBeInTheDocument();
    expect(within(details).getByText('/orders')).toBeInTheDocument();
    expect(within(details).getByText('متصل')).toBeInTheDocument();
  });

  it('shows offline, stack, details, breadcrumbs and performance when present', async () => {
    h.rows = [rec({
      online: false, source: '', stack: 'at fn (a.js:1)', details: 'extra info',
      breadcrumbs: [{ timestamp: now(), category: 'nav', message: 'went home', data: { a: 1 } }],
      performance: { lcp: 10 },
    })];
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByText('غير متصل')).toBeInTheDocument();
    expect(screen.getByText('غير متوفر')).toBeInTheDocument();
    expect(screen.getByText('at fn (a.js:1)')).toBeInTheDocument();
    expect(screen.getByText('extra info')).toBeInTheDocument();
    expect(screen.getByText('went home')).toBeInTheDocument();
    expect(screen.getByText('{"a":1}')).toBeInTheDocument();
    expect(screen.getByText('لقطة الأداء وقت الخطأ')).toBeInTheDocument();
  });

  it('says when there are no breadcrumbs', async () => {
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByText('لا توجد خطوات سابقة مسجلة لهذا الحدث.')).toBeInTheDocument();
  });

  it('filters by search, category and severity', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    const list = () => screen.getByText('الأحداث المسجلة').parentElement!;
    await user.type(screen.getByPlaceholderText(/ابحث في الرسالة/), 'GET /api');
    expect(list()).toHaveTextContent('(1)');
    await user.clear(screen.getByPlaceholderText(/ابحث في الرسالة/));
    const [cat, sev] = screen.getAllByRole('combobox');
    await user.selectOptions(cat, 'hydration');
    expect(list()).toHaveTextContent('(1)');
    await user.selectOptions(cat, 'all');
    await user.selectOptions(sev, 'network');
    expect(list()).toHaveTextContent('(1)');
  });

  it('quick filters toggle by route and category', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    const list = () => screen.getByText('الأحداث المسجلة').parentElement!;
    await user.click(screen.getByRole('button', { name: '/orders (1)' }));
    expect(list()).toHaveTextContent('(1)');
    await user.click(screen.getByRole('button', { name: '/orders (1)' }));
    expect(list()).toHaveTextContent('(3)');
    await user.click(screen.getByRole('button', { name: 'HTTP 5xx' }));
    expect(list()).toHaveTextContent('(1)');
    await user.click(screen.getByRole('button', { name: 'HTTP 5xx' }));
    await user.click(screen.getByRole('button', { name: 'Hydration' }));
    expect(list()).toHaveTextContent('(1)');
    await user.click(screen.getByRole('button', { name: 'كل الصفحات' }));
  });

  it('turns reproduce mode on and off', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByLabelText('تفعيل'));
    expect(h.setRepro).toHaveBeenCalledWith(true);
    expect(screen.getByText('مفعّل')).toBeInTheDocument();
  });

  it('starts with reproduce mode on when it was saved', async () => {
    h.repro = true;
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByLabelText('مفعّل')).toBeChecked();
  });

  it('copies the full report with filters', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByRole('button', { name: /نسخ التقرير/ }));
    const payload = JSON.parse(h.copy.mock.calls[0][0] as string);
    expect(payload.count).toBe(4);
    expect(payload.activeFilters).toMatchObject({ category: 'all', severity: 'all', route: 'all' });
    expect(await screen.findByText('تم النسخ')).toBeInTheDocument();
  });

  it('copies one record', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getAllByRole('button', { name: /نسخ/ })[1]);
    expect(JSON.parse(h.copy.mock.calls[0][0] as string).record).toBeTruthy();
  });

  it('falls back to a prompt when the copy fails', async () => {
    const user = setupUser();
    h.copy.mockResolvedValue(false);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByRole('button', { name: /نسخ التقرير/ }));
    expect(prompt).toHaveBeenCalled();
    prompt.mockRestore();
  });

  it('downloads the JSON report', async () => {
    const user = setupUser();
    const create = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByRole('button', { name: /تنزيل JSON/ }));
    expect(create).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('confirms before clearing the log', async () => {
    const user = setupUser();
    render(<AdminDeviceErrorsPanel />);
    await flush();
    await user.click(screen.getByRole('button', { name: /مسح السجل/ }));
    expect(h.clear).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'حذف السجل' }));
    expect(h.clear).toHaveBeenCalled();
    expect(screen.getByText('لا توجد أحداث مطابقة')).toBeInTheDocument();
  });

  it('reloads when the monitor event fires', async () => {
    h.rows = [];
    render(<AdminDeviceErrorsPanel />);
    await flush();
    h.rows = [rec()];
    await act(async () => { window.dispatchEvent(new Event('marketplat:device-errors')); await Promise.resolve(); });
    expect(screen.getAllByText('TypeError boom').length).toBeGreaterThan(0);
  });

  it('counts recent events on the timeline', async () => {
    render(<AdminDeviceErrorsPanel />);
    await flush();
    expect(screen.getByLabelText('رسم بياني للأخطاء خلال آخر ساعة')).toBeInTheDocument();
  });
});
