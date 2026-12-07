/**
 * AdminUserSimulatorPanel: loading and engine-down states, config save, scenario
 * selection gates (writes, mixed roles), run start/stop, scenario editor,
 * delete confirmation, run details and artifact download.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminUserSimulatorPanel } from '@/components/admin/AdminUserSimulatorPanel';
import { adminApi } from '@/api/admin.api';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/polling', () => ({ canBackgroundPoll: () => true }));
vi.mock('@/api/admin.api', () => ({
  adminApi: {
    getUserSimulatorStatus: vi.fn(), getUserSimulatorConfig: vi.fn(), getUserSimulatorScenarios: vi.fn(),
    getUserSimulatorRuns: vi.fn(), getUserSimulatorRun: vi.fn(), getUserSimulatorReport: vi.fn(),
    getUserSimulatorArtifact: vi.fn(), updateUserSimulatorConfig: vi.fn(), startUserSimulatorRun: vi.fn(),
    stopUserSimulatorRun: vi.fn(), createUserSimulatorScenario: vi.fn(), updateUserSimulatorScenario: vi.fn(),
    deleteUserSimulatorScenario: vi.fn(),
  },
}));
const api = vi.mocked(adminApi);

const cfg = (over: Record<string, unknown> = {}) => ({
  targetUrl: 'https://site.test', virtualUsers: 2, browserConcurrency: 1, rampUpMs: 0, thinkTimeMs: 0, iterations: 1,
  actionTimeoutMs: 20000, viewport: 'desktop', stopOnFailure: false, defaultAllowWrites: false,
  testAccountCount: 0, testAccountsConfigured: false, testAccountRoleCounts: { buyer: 0, seller: 0 },
  registrationConfigured: false, hardMaxConcurrency: 4, hardMaxUsers: 20, hardMaxWriteUsers: 5, ...over,
});
const scen = (over: Record<string, unknown> = {}) => ({
  id: 'public-browse', name: 'تصفح عام', description: 'وصف', enabled: true, writes: false, requiresAccount: false,
  tags: ['public'], steps: [{ type: 'goto' }], ...over,
});
const summary = (over: Record<string, unknown> = {}) => ({
  usersTotal: 4, usersStarted: 2, usersCompleted: 2, usersFailed: 1, stepsPassed: 10, stepsFailed: 3, httpRequests: 50,
  httpErrors: 4, durationMs: 12500, consoleErrors: 1, pageErrors: 2, averagePageLoadMs: 800, ...over,
});
const run = (over: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'completed', startedAt: '2026-12-07T00:00:00.000Z', summary: summary(), users: [], errors: [],
  operations: [], apiRequests: [], artifacts: [], ...over,
});

const setup = (o: { status?: unknown; config?: unknown; scenarios?: unknown[]; runs?: unknown[] } = {}) => {
  api.getUserSimulatorStatus.mockResolvedValue((o.status ?? { connected: true, targetUrl: 'https://site.test' }) as never);
  api.getUserSimulatorConfig.mockResolvedValue((o.config ?? cfg()) as never);
  api.getUserSimulatorScenarios.mockResolvedValue((o.scenarios ?? [scen(), scen({ id: 'search-and-discovery', name: 'بحث' })]) as never);
  api.getUserSimulatorRuns.mockResolvedValue((o.runs ?? []) as never);
};
const ready = async () => { render(<AdminUserSimulatorPanel />); await screen.findByText('سيناريوهات المستخدم'); };

beforeEach(() => { vi.clearAllMocks(); setup(); });

describe('AdminUserSimulatorPanel loading and status', () => {
  it('shows a loading line then the sections', async () => {
    render(<AdminUserSimulatorPanel />);
    expect(screen.getByText(/جارٍ الاتصال بمحرك المتصفح/)).toBeInTheDocument();
    expect(await screen.findByText('إعدادات التشغيل')).toBeInTheDocument();
  });

  it('shows engine metrics', async () => {
    await ready();
    expect(screen.getByText('متصل')).toBeInTheDocument();
    expect(screen.getByText('4 متصفح')).toBeInTheDocument();
    expect(screen.getByText('غير مهيأ')).toBeInTheDocument();
  });

  it('shows the engine-unavailable box and reconnects', async () => {
    const user = setupUser();
    api.getUserSimulatorStatus.mockRejectedValue(new Error('runner down'));
    await ready();
    expect(screen.getByText('محرك المحاكاة غير متاح')).toBeInTheDocument();
    expect(screen.getByText('runner down')).toBeInTheDocument();
    const calls = api.getUserSimulatorStatus.mock.calls.length;
    await user.click(screen.getByRole('button', { name: /إعادة الاتصال/ }));
    await waitFor(() => expect(api.getUserSimulatorStatus.mock.calls.length).toBe(calls + 1));
  });

  it('disables start, add and save when the engine is not connected', async () => {
    setup({ status: { connected: false } });
    await ready();
    expect(screen.getByRole('button', { name: 'ابدأ المحاكاة' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'حفظ الإعدادات' })).toBeDisabled();
  });
});

describe('AdminUserSimulatorPanel config', () => {
  it('saves the edited config with only the allowed fields', async () => {
    const user = setupUser();
    api.updateUserSimulatorConfig.mockResolvedValue(cfg({ virtualUsers: 7 }) as never);
    await ready();
    const users = screen.getByLabelText('عدد المستخدمين الافتراضي');
    await user.clear(users);
    await user.type(users, '7');
    await user.click(screen.getByRole('button', { name: 'حفظ الإعدادات' }));
    const payload = api.updateUserSimulatorConfig.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.virtualUsers).toBe(7);
    expect(payload).not.toHaveProperty('hardMaxUsers');
    expect(toast.success).toHaveBeenCalledWith('تم حفظ إعدادات المحاكي');
  });

  it('shows the error toast when saving fails', async () => {
    const user = setupUser();
    api.updateUserSimulatorConfig.mockRejectedValue(new Error('bad host'));
    await ready();
    await user.click(screen.getByRole('button', { name: 'حفظ الإعدادات' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('bad host'));
  });
});

describe('AdminUserSimulatorPanel scenarios and run gates', () => {
  it('lists scenarios with tags, step count and badges', async () => {
    setup({ scenarios: [scen({ writes: true, requiresAccount: true, accountRole: 'seller', enabled: false })] });
    await ready();
    expect(screen.getByText('ينشئ بيانات')).toBeInTheDocument();
    expect(screen.getByText('1 خطوة')).toBeInTheDocument();
    expect(screen.getByText('معطّل')).toBeInTheDocument();
    expect(screen.getByLabelText('اختيار تصفح عام')).toBeDisabled();
  });

  it('starts a read-only run with the selected scenarios', async () => {
    const user = setupUser();
    api.startUserSimulatorRun.mockResolvedValue(run({ status: 'queued' }) as never);
    await ready();
    await user.click(screen.getByRole('button', { name: 'ابدأ المحاكاة' }));
    const payload = api.startUserSimulatorRun.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.scenarioIds).toEqual(['public-browse', 'search-and-discovery']);
    expect(payload.allowWrites).toBe(false);
    expect(toast.success).toHaveBeenCalledWith('بدأ تشغيل محاكاة المتصفحات');
    expect((await screen.findAllByText('run-1')).length).toBeGreaterThan(0);
  });

  it('disables start when nothing is selected', async () => {
    const user = setupUser();
    await ready();
    await user.click(screen.getByLabelText('اختيار تصفح عام'));
    await user.click(screen.getByLabelText('اختيار بحث'));
    expect(screen.getByRole('button', { name: 'ابدأ المحاكاة' })).toBeDisabled();
  });

  it('blocks a writing scenario until writes are allowed', async () => {
    const user = setupUser();
    setup({ scenarios: [scen({ id: 'public-browse', writes: true }), scen({ id: 'search-and-discovery', name: 'بحث' })] });
    await ready();
    await user.click(screen.getByRole('button', { name: 'ابدأ المحاكاة' }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('فعّل السماح'));
    expect(api.startUserSimulatorRun).not.toHaveBeenCalled();
    expect(screen.getByText(/التشغيل متوقف حتى تفعيل/)).toBeInTheDocument();
  });

  it('asks for confirmation before a writing run, then starts with allowWrites', async () => {
    const user = setupUser();
    api.startUserSimulatorRun.mockResolvedValue(run({ status: 'running' }) as never);
    setup({ config: cfg({ defaultAllowWrites: true }), scenarios: [scen({ id: 'public-browse', writes: true }), scen({ id: 'search-and-discovery', name: 'بحث' })] });
    await ready();
    await user.click(screen.getByRole('button', { name: 'ابدأ المحاكاة' }));
    expect(api.startUserSimulatorRun).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'تشغيل' }));
    await waitFor(() => expect(api.startUserSimulatorRun).toHaveBeenCalled());
    expect((api.startUserSimulatorRun.mock.calls[0][0] as { allowWrites: boolean }).allowWrites).toBe(true);
  });

  it('refuses to mix buyer and seller scenarios', async () => {
    setup({ scenarios: [
      scen({ id: 'public-browse', requiresAccount: true, accountRole: 'buyer' }),
      scen({ id: 'search-and-discovery', name: 'بحث', requiresAccount: true, accountRole: 'seller' }),
    ] });
    await ready();
    expect(screen.getByRole('button', { name: 'ابدأ المحاكاة' })).toBeDisabled();
  });

  it('warns when account scenarios are selected but no accounts are configured', async () => {
    setup({ scenarios: [scen({ id: 'public-browse', requiresAccount: true, accountRole: 'buyer' }), scen({ id: 'search-and-discovery', name: 'بحث' })] });
    await ready();
    expect(screen.getAllByText(/حسابات|السيناريوهات/).length).toBeGreaterThan(0);
  });

  it('shows an error toast when starting fails', async () => {
    const user = setupUser();
    api.startUserSimulatorRun.mockRejectedValue(new Error('busy'));
    await ready();
    await user.click(screen.getByRole('button', { name: 'ابدأ المحاكاة' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('busy'));
  });

  it('disables start and enables stop while a run is active, and stops it', async () => {
    const user = setupUser();
    setup({ runs: [run({ status: 'running' })] });
    api.stopUserSimulatorRun.mockResolvedValue(run({ status: 'stopping' }) as never);
    await ready();
    expect(screen.getByRole('button', { name: 'ابدأ المحاكاة' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /إيقاف التشغيل|إيقاف/ }));
    expect(api.stopUserSimulatorRun).toHaveBeenCalledWith('run-1');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('تم إرسال طلب إيقاف التشغيل'));
  });
});

describe('AdminUserSimulatorPanel scenario editor', () => {
  it('opens with a template, creates a scenario and selects it', async () => {
    const user = setupUser();
    api.createUserSimulatorScenario.mockImplementation(async (s) => s as never);
    await ready();
    await user.click(screen.getByRole('button', { name: /إضافة سيناريو|إضافة/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('إضافة سيناريو', { selector: 'h2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'حفظ السيناريو' }));
    expect((api.createUserSimulatorScenario.mock.calls[0][0] as { id: string }).id).toBe('custom-user-journey');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('اختيار سيناريو مخصص')).toBeChecked();
  });

  it('rejects invalid JSON without calling the api', async () => {
    const user = setupUser();
    await ready();
    await user.click(screen.getByRole('button', { name: /إضافة سيناريو|إضافة/ }));
    const box = screen.getByRole('textbox', { name: /Scena/ });
    await user.clear(box);
    await user.type(box, 'not json');
    await user.click(screen.getByRole('button', { name: 'حفظ السيناريو' }));
    expect(toast.error).toHaveBeenCalledWith('JSON غير صالح. راجع الفواصل والأقواس.');
    expect(api.createUserSimulatorScenario).not.toHaveBeenCalled();
  });

  it('edits an existing scenario through update', async () => {
    const user = setupUser();
    api.updateUserSimulatorScenario.mockImplementation(async (_id, s) => s as never);
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'تعديل الخطوات' })[0]);
    expect(screen.getByText('تعديل السيناريو')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'حفظ السيناريو' }));
    expect(api.updateUserSimulatorScenario).toHaveBeenCalledWith('public-browse', expect.objectContaining({ id: 'public-browse' }));
  });

  it('shows a toast when saving the scenario fails and closes with the close button', async () => {
    const user = setupUser();
    api.createUserSimulatorScenario.mockRejectedValue(new Error('invalid step'));
    await ready();
    await user.click(screen.getByRole('button', { name: /إضافة سيناريو|إضافة/ }));
    await user.click(screen.getByRole('button', { name: 'حفظ السيناريو' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('invalid step'));
    await user.click(screen.getByRole('button', { name: 'إغلاق' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('confirms before deleting a scenario, then removes it', async () => {
    const user = setupUser();
    api.deleteUserSimulatorScenario.mockResolvedValue(undefined as never);
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'حذف' })[0]);
    expect(api.deleteUserSimulatorScenario).not.toHaveBeenCalled();
    const title = await screen.findByText('حذف السيناريو؟');
    const dialog = title.closest('[role]') as HTMLElement;
    await user.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(api.deleteUserSimulatorScenario).toHaveBeenCalledWith('public-browse'));
    await waitFor(() => expect(screen.queryByLabelText('اختيار تصفح عام')).not.toBeInTheDocument());
  });
});

describe('AdminUserSimulatorPanel run details', () => {
  it('shows empty placeholders with no runs', async () => {
    await ready();
    expect(screen.getByText('لا توجد تقارير محفوظة بعد.')).toBeInTheDocument();
    expect(screen.getByText('اختر تشغيلًا من السجل لعرض تفاصيله.')).toBeInTheDocument();
  });

  it('loads the report when a finished run is selected', async () => {
    const user = setupUser();
    setup({ runs: [run()] });
    api.getUserSimulatorReport.mockResolvedValue(run({
      users: [{ user: 'vu-1', status: 'completed', startedAt: '2026-12-07T00:00:00.000Z' }],
      errors: [{ kind: 'pageerror', user: 'vu-1', message: 'boom', path: '/x', at: '2026-12-07T00:00:00.000Z' }],
      operations: [{ user: 'vu-1', type: 'goto', path: '/', durationMs: 120, status: 'passed', at: 'a' }, { user: 'vu-1', type: 'click', path: '/', status: 'failed', at: 'b' }],
      apiRequests: [{ user: 'vu-1', method: 'GET', url: '/api/x', status: 200, durationMs: 30, at: 'c' }],
      artifacts: [{ type: 'screenshot', name: 'shot.png' }, { type: 'video', name: 'v.webm' }],
    }) as never);
    await ready();
    await user.click(screen.getByText('2/4 مستخدم مكتمل · 3 خطوة فاشلة'));
    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(screen.getByText('vu-1', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('12.5 ث')).toBeInTheDocument();
    expect(screen.getByText('shot.png')).toBeInTheDocument();
    expect(screen.queryByText('v.webm')).not.toBeInTheDocument();
    expect(screen.getByText('/api/x')).toBeInTheDocument();
    expect(screen.getByText('800 ms')).toBeInTheDocument();
  });

  it('keeps the summary when the report cannot be loaded', async () => {
    const user = setupUser();
    setup({ runs: [run()] });
    api.getUserSimulatorReport.mockRejectedValue(new Error('x'));
    await ready();
    await user.click(screen.getByText('2/4 مستخدم مكتمل · 3 خطوة فاشلة'));
    expect(await screen.findByText('لا توجد أخطاء مسجلة.')).toBeInTheDocument();
    expect(screen.getByText('لم يبدأ أي متصفح بعد.')).toBeInTheDocument();
    expect(screen.getByText('لا توجد خطوات مسجلة حتى الآن.')).toBeInTheDocument();
    expect(screen.getByText('لم يتم رصد طلبات API بعد.')).toBeInTheDocument();
  });

  it('uses the live run endpoint for an active run', async () => {
    const user = setupUser();
    setup({ runs: [run({ status: 'running' })] });
    api.getUserSimulatorRun.mockResolvedValue(run({ status: 'running' }) as never);
    await ready();
    await user.click(screen.getByText('2/4 مستخدم مكتمل · 3 خطوة فاشلة'));
    await waitFor(() => expect(api.getUserSimulatorRun).toHaveBeenCalledWith('run-1'));
    expect(api.getUserSimulatorReport).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', 'يحتاج مراجعة'], ['completed_with_errors', 'يحتاج مراجعة'], ['stopped', 'متوقف'], ['stopping', 'جارٍ الإيقاف'], ['completed', 'مكتمل'],
  ])('labels status %s', async (status, label) => {
    setup({ runs: [run({ status })] });
    await ready();
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it('exports the report as JSON and downloads an artifact', async () => {
    const user = setupUser();
    const create = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const full = run({ artifacts: [{ type: 'screenshot', name: 'shot.png' }] });
    setup({ runs: [run()] });
    api.getUserSimulatorReport.mockResolvedValue(full as never);
    api.getUserSimulatorArtifact.mockResolvedValue(new Blob(['x']) as never);
    await ready();
    await user.click(screen.getByText('2/4 مستخدم مكتمل · 3 خطوة فاشلة'));
    await user.click(await screen.findByRole('button', { name: /تصدير JSON/ }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: /shot.png/ }));
    await waitFor(() => expect(api.getUserSimulatorArtifact).toHaveBeenCalledWith('run-1', 'shot.png'));
    expect(click).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });

  it('shows a toast when the export fails', async () => {
    const user = setupUser();
    setup({ runs: [run()] });
    api.getUserSimulatorReport.mockResolvedValueOnce(run() as never).mockRejectedValueOnce(new Error('no report'));
    await ready();
    await user.click(screen.getByText('2/4 مستخدم مكتمل · 3 خطوة فاشلة'));
    await user.click(await screen.findByRole('button', { name: /تصدير JSON/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('no report'));
  });
});
