import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DraftsCenterClient } from '@/components/settings/DraftsCenterClient';

const m = vi.hoisted(() => ({
  list: vi.fn(), del: vi.fn(), sync: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));
vi.mock('@/lib/offlineAdDrafts', () => ({
  listAdDrafts: m.list, deleteAdDraft: m.del,
  draftDisplayTitle: (d: { title?: string }) => d.title ?? 'بدون عنوان',
  draftKindLabel: (k: string) => (k === 'ad' ? 'إعلان' : k),
}));
vi.mock('@/lib/offlineDraftResume', () => ({ resumeHrefForDraft: (d: { id: string }) => `/resume/${d.id}` }));
vi.mock('@/lib/offlineDraftPublisher', () => ({ syncPendingOfflineDrafts: m.sync }));
vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/store/auth.store', () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'u1' } }) }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const d = (id: string, status: string, updatedAt: string, extra: object = {}) => ({ id, status, updatedAt, kind: 'ad', title: `t-${id}`, ...extra });
const seed = () => [
  d('a', 'draft', '2026-12-01T10:00:00Z'),
  d('b', 'failed', '2026-12-03T10:00:00Z', { lastError: 'boom' }),
  d('c', 'synced', '2026-12-02T10:00:00Z'),
  d('p', 'pending_sync', '2026-12-04T10:00:00Z'),
];

beforeEach(() => {
  vi.clearAllMocks();
  m.list.mockResolvedValue(seed());
  m.del.mockResolvedValue(undefined);
  m.sync.mockResolvedValue({ sent: 0, failed: 0 });
});

const ready = async () => { render(<DraftsCenterClient />); await screen.findByText(/t-a/); };

describe('DraftsCenterClient', () => {
  it('lists drafts for the signed-in user, newest first, with tab counts', async () => {
    await ready();
    expect(m.list).toHaveBeenCalledWith('u1');
    const items = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(items[0]).toContain('t-p');
    expect(items[3]).toContain('t-a');
    expect(screen.getByRole('button', { name: /^الكل \(4\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^مسودة \(2\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^فشل النشر \(1\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^منشور \(1\)/ })).toBeInTheDocument();
  });

  it('filters by tab', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /^فشل النشر \(1\)/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('boom')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^مسودة \(2\)/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: /^منشور \(1\)/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('shows the empty state text for each tab', async () => {
    m.list.mockResolvedValue([]);
    render(<DraftsCenterClient />);
    expect(await screen.findByText(/لا مسودات —/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^فشل النشر/ }));
    expect(screen.getByText(/لا مسودات فاشلة/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^منشور/ }));
    expect(screen.getByText(/بانتظار التنظيف/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^مسودة \(0\)/ }));
    expect(screen.getByText(/قيد التحرير/)).toBeInTheDocument();
  });

  it('shows an error toast when loading fails', async () => {
    m.list.mockRejectedValue(new Error('idb'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<DraftsCenterClient />);
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('تعذّر تحميل المسودات'));
  });

  it('links failed drafts to a retry and others to continue editing', async () => {
    await ready();
    expect(screen.getByRole('link', { name: 'إعادة المحاولة' })).toHaveAttribute('href', '/resume/b');
    expect(screen.getAllByRole('link', { name: 'متابعة التعديل' })).toHaveLength(3);
  });

  it('deletes one draft after confirmation', async () => {
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: 'حذف المسودة' })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('حذف المسودة؟')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(m.del).toHaveBeenCalledWith('p'));
    expect(m.toast.success).toHaveBeenCalledWith('حُذفت المسودة');
  });

  it('reports a delete failure', async () => {
    m.del.mockRejectedValue(new Error('x'));
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: 'حذف المسودة' })[0]);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('تعذّر الحذف'));
  });

  it('deletes all synced drafts', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /حذف المنشور/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(m.del).toHaveBeenCalledWith('c'));
    expect(m.del).toHaveBeenCalledTimes(1);
    expect(m.toast.success).toHaveBeenCalledWith('حُذف 1 مسودة منشورة');
  });

  it.each([
    [{ sent: 2, failed: 0 }, 'success', 'تم نشر 2 مسودة'],
    [{ sent: 0, failed: 1 }, 'error', 'فشل نشر 1 مسودة'],
    [{ sent: 0, failed: 0 }, 'message', 'لا شيء للنشر الآن'],
  ])('publishing failed drafts reports %j', async (res, kind, text) => {
    m.sync.mockResolvedValue(res);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /نشر الفاشل/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect((m.toast as Record<string, ReturnType<typeof vi.fn>>)[kind]).toHaveBeenCalledWith(text));
    expect(m.sync).toHaveBeenCalledWith({ userId: 'u1', includeFailed: true });
  });

  it('disables bulk actions when there is nothing to act on, and refresh reloads', async () => {
    m.list.mockResolvedValue([d('a', 'draft', '2026-12-01T10:00:00Z')]);
    render(<DraftsCenterClient />);
    await screen.findByText(/t-a/);
    expect(screen.getByRole('button', { name: /نشر الفاشل/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /حذف المنشور/ })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: /تحديث/ }));
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
  });
});
