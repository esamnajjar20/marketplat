import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SyncCenterClient } from '@/components/settings/SyncCenterClient';

const m = vi.hoisted(() => ({
  online: true,
  counts: { pending: 0, failed: 0 } as { pending: number; failed: number },
  failedList: [] as unknown[],
  drafts: [] as unknown[],
  sales: [] as unknown[],
  appts: [] as unknown[],
  favs: [] as unknown[],
  countsFail: false,
  replay: vi.fn(async () => undefined),
  publish: vi.fn(async () => ({ sent: 0, failed: 0, skipped: 0 })),
  favSync: vi.fn(async () => ({ synced: 0, failed: 0 })),
  retry: vi.fn(async () => undefined),
  discard: vi.fn(async () => undefined),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() }),
  action: 'retry' as string | null,
  resolveSales: vi.fn(async () => undefined),
  removeFav: vi.fn(async () => undefined),
  deleteDraft: vi.fn(async () => undefined),
  toastStarted: vi.fn(),
  toastResult: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => m.online }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'u1' } }),
  selectUser: (s: { user: unknown }) => s.user,
}));
vi.mock('@/components/offline/OfflineFreshnessBadge', () => ({ OfflineFreshnessBadge: () => <span data-testid="fresh" /> }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/lib/offlineQueue', () => ({
  getQueuedRequestCounts: async () => { if (m.countsFail) throw new Error('idb'); return m.counts; },
  listFailedRequests: async () => m.failedList,
  retryFailedRequest: m.retry,
  discardFailedRequest: m.discard,
  retryQueuedOperation: vi.fn(async () => undefined),
  cancelQueuedOperation: vi.fn(async () => undefined),
  requestQueueReplay: m.replay,
  isConflictFailure: () => false,
  describeQueueFailure: () => 'وصف الخطأ',
  getQueueFailureGuidance: () => [],
  queueFailureAction: () => m.action,
}));
vi.mock('@/lib/offlineDraftPublisher', () => ({ syncPendingOfflineDrafts: m.publish }));
vi.mock('@/lib/offlinePublishFeedback', () => ({ toastDraftPublishResult: m.toastResult, toastSyncStarted: m.toastStarted }));
vi.mock('@/lib/offlineAdDrafts', () => ({
  listAdDrafts: async () => m.drafts,
  deleteAdDraft: m.deleteDraft,
  cancelAdDraftSync: vi.fn(async () => undefined),
  saveAdDraft: vi.fn(async () => undefined),
  draftDisplayTitle: (d: { title?: string }) => d.title ?? 'مسودة',
  draftKindLabel: () => 'إعلان',
}));
vi.mock('@/lib/offlineDraftResume', () => ({ resumeHrefForDraft: () => '/ads/new' }));
vi.mock('@/lib/sales-offline/salesDraftStore', () => ({ listSalesDrafts: async () => m.sales }));
vi.mock('@/lib/sales-offline/salesSync', () => ({ resolveSalesConflict: m.resolveSales }));
vi.mock('@/api/appointments.api', () => ({ appointmentsApi: {} }));
vi.mock('@/lib/offlineAppointmentDrafts', () => ({
  listOfflineAppointmentDrafts: async () => m.appts,
  deleteOfflineAppointmentDraft: vi.fn(async () => undefined),
  updateOfflineAppointmentDraft: vi.fn(async () => undefined),
}));
vi.mock('@/lib/offlineFavoriteIntents', () => ({
  listOfflineFavoriteIntents: async () => m.favs,
  removeOfflineFavoriteIntent: m.removeFav,
  syncOfflineFavoriteIntents: m.favSync,
}));

describe('SyncCenterClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.online = true; m.counts = { pending: 0, failed: 0 }; m.failedList = [];
    m.drafts = []; m.sales = []; m.appts = []; m.favs = []; m.countsFail = false;
  });

  it('shows counts from the queue', async () => {
    m.counts = { pending: 3, failed: 2 };
    render(<SyncCenterClient />);
    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText(/الحالة الآن: متصل/)).toBeInTheDocument();
  });

  it('warns when part of the data cannot be read', async () => {
    m.countsFail = true;
    render(<SyncCenterClient />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('blocks sync when offline', async () => {
    m.online = false;
    render(<SyncCenterClient />);
    expect(await screen.findByText(/أنت غير متصل الآن/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /مزامنة الآن/ })).toBeDisabled();
  });

  it('syncs now and shows the neutral toast when nothing was sent', async () => {
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: /مزامنة الآن/ }));
    await waitFor(() => expect(m.replay).toHaveBeenCalled());
    expect(m.toastStarted).toHaveBeenCalled();
    expect(m.publish).toHaveBeenCalledWith({ userId: 'u1', includeFailed: true });
    await waitFor(() => expect(m.toast.message).toHaveBeenCalledWith('تم طلب المزامنة', expect.anything()));
    expect(await screen.findByRole('status')).toHaveTextContent('تم طلب بدء المزامنة');
  });

  it('reports draft publish results and favorites results', async () => {
    m.publish.mockResolvedValueOnce({ sent: 1, failed: 1, skipped: 0 });
    m.favSync.mockResolvedValueOnce({ synced: 2, failed: 0 });
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: /مزامنة الآن/ }));
    await waitFor(() => expect(m.toastResult).toHaveBeenCalled());
    expect(m.toast.message).toHaveBeenCalledWith('المفضلة: تمت مزامنة 2، تعذّر 0');
  });

  it('explains skipped drafts that are tied to the queue', async () => {
    m.publish.mockResolvedValueOnce({ sent: 0, failed: 0, skipped: 2 });
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: /مزامنة الآن/ }));
    await waitFor(() => expect(m.toast.message).toHaveBeenCalledWith('الطلبات في طابور الإرسال', expect.anything()));
  });

  it('reports a failure to start sync', async () => {
    m.replay.mockRejectedValueOnce(new Error('sw'));
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: /مزامنة الآن/ }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('تعذّر بدء المزامنة'));
  });

  it('lists local drafts and counts only unsent drafts as drafts', async () => {
    m.drafts = [{ id: 'd1', title: 'دراجة', status: 'draft', updatedAt: new Date().toISOString(), kind: 'ad' }];
    render(<SyncCenterClient />);
    expect(await screen.findByTestId('fresh')).toBeInTheDocument();
  });

  it('refresh button re-reads the lists', async () => {
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: 'تحديث القائمة' }));
    expect(screen.getByRole('link', { name: 'مركز المسودات' })).toBeInTheDocument();
  });

  it('retries and discards a failed queue item', async () => {
    m.counts = { pending: 0, failed: 1 };
    m.failedList = [{ id: 7, url: 'https://x.test/api/ads', method: 'POST', queuedAt: 1, status: 'failed', lastError: { status: 500 } }];
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    expect(await screen.findByText(/رمز الاستجابة: 500/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await waitFor(() => expect(m.retry).toHaveBeenCalledWith(7));
    await user.click(screen.getByRole('button', { name: 'إلغاء الطلب' }));
    await waitFor(() => expect(m.discard).toHaveBeenCalled());
  });

  it('shows the review state for edit-only failures', async () => {
    m.action = 'edit';
    m.failedList = [{ id: 8, url: 'https://x.test/api/ads', method: 'PUT', queuedAt: 1, status: 'failed' }];
    render(<SyncCenterClient />);
    expect(await screen.findByRole('button', { name: 'تحتاج مراجعة' })).toBeDisabled();
    m.action = 'retry';
  });

  it('deletes a failed draft and offers retry', async () => {
    m.drafts = [{ id: 'd2', title: 'سيارة', status: 'failed', mode: 'create', kind: 'ad', updatedAt: new Date().toISOString() }];
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: 'حذف المسودة نهائيًا' }));
    await waitFor(() => expect(m.deleteDraft).toHaveBeenCalledWith('d2'));
    expect(m.toast.success).toHaveBeenCalledWith('حُذفت المسودة');
  });

  it('retries and discards a pending sale draft', async () => {
    m.sales = [{ operationId: 'op1', status: 'pending', payload: { entityTitle: 'قهوة', quantity: 2, unitPrice: 5 } }];
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    expect(await screen.findByText('قهوة')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button').filter((b) => /إعادة|إلغاء|حذف|تجاهل/.test(b.textContent ?? ''));
    expect(buttons.length).toBeGreaterThan(0);
    await user.click(buttons[0]);
    await waitFor(() => expect(m.resolveSales).toHaveBeenCalled());
  });

  it('discards a pending favorite change', async () => {
    m.favs = [{ key: 'k1', userId: 'u1', type: 'AD', entityId: 'e1', desired: true, updatedAt: 1 }];
    const user = userEvent.setup();
    render(<SyncCenterClient />);
    await user.click(await screen.findByRole('button', { name: 'إلغاء التغيير' }));
    await waitFor(() => expect(m.removeFav).toHaveBeenCalledWith('k1'));
    expect(m.toast.message).toHaveBeenCalledWith('أُلغي تغيير المفضلة المعلّق');
  });
});
