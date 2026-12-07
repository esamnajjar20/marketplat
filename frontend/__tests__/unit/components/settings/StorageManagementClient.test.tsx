import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { StorageManagementClient } from '@/components/settings/StorageManagementClient';

const m = vi.hoisted(() => ({
  collect: vi.fn(), clearByName: vi.fn(), clearAll: vi.fn(), clearBrowsable: vi.fn(), clearCatalogs: vi.fn(), clearDrafts: vi.fn(),
}));
vi.mock('@/lib/storageStats', () => ({
  collectStorageStats: m.collect, clearCacheByName: m.clearByName, clearAllMarketCaches: m.clearAll, clearBrowsableCaches: m.clearBrowsable,
  formatStorageBytes: (n: number) => `${n}B`,
}));
vi.mock('@/lib/downloadStorage', () => ({ clearCatalogDownloads: m.clearCatalogs }));
vi.mock('@/lib/offlineAdDrafts', () => ({ clearDraftOnlyAdDrafts: m.clearDrafts }));
vi.mock('@/components/shared/DataSaverToggle', () => ({ DataSaverToggle: () => <div data-testid="saver" /> }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock('@/store/auth.store', () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'u1' } }) }));

const stats = (over: Record<string, unknown> = {}) => ({
  supported: true, quotaBytes: 1000, usageBytes: 700, totalBytes: 300, totalEntries: 12, pressure: 'ok',
  caches: [
    { name: 'market-images', label: 'الصور', bytes: 200, entries: 5, clearable: true },
    { name: 'market-api', label: 'بيانات API', bytes: 100, entries: 0, clearable: true },
    { name: 'market-core', label: 'الحزمة الأساسية', bytes: 0, entries: 3, clearable: false },
  ],
  extras: { catalogDownloads: 2, catalogBytes: 50, offlineDrafts: 3, pendingDrafts: 1 },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.collect.mockResolvedValue(stats());
  for (const k of ['clearByName', 'clearAll', 'clearBrowsable', 'clearCatalogs', 'clearDrafts'] as const) m[k].mockResolvedValue(undefined);
});

const ready = async () => { render(<StorageManagementClient />); await screen.findByText('الصور'); };
const confirm = async () => {
  const dialog = await screen.findByRole('dialog');
  await userEvent.click(within(dialog).getByRole('button', { name: 'مسح' }));
};

describe('StorageManagementClient', () => {
  it('collects stats for the current user and shows usage, percent and quota', async () => {
    await ready();
    expect(m.collect).toHaveBeenCalledWith('u1');
    expect(screen.getByText('700B')).toBeInTheDocument();
    expect(screen.getByText(/70%/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70');
    expect(screen.getByText(/المتبقي تقريبًا 300B/)).toBeInTheDocument();
    expect(screen.getByText(/12 عنصر/)).toBeInTheDocument();
  });

  it('shows pending draft and catalog counts', async () => {
    await ready();
    expect(screen.getByText(/2 تنزيل · 50B/)).toBeInTheDocument();
    expect(screen.getByText(/3 مسودة/)).toBeInTheDocument();
    expect(screen.getByText(/1 بانتظار المزامنة/)).toBeInTheDocument();
  });

  it('shows the unsupported message when storage is unavailable', async () => {
    m.collect.mockResolvedValue(stats({ supported: false }));
    render(<StorageManagementClient />);
    expect(await screen.findByText('التخزين المحلي غير متاح في هذا المتصفح')).toBeInTheDocument();
  });

  it('shows an error alert when stats cannot be read', async () => {
    m.collect.mockRejectedValue(new Error('x'));
    render(<StorageManagementClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر قراءة بيانات التخزين');
  });

  it('handles missing quota and shows the empty cache message', async () => {
    m.collect.mockResolvedValue(stats({ quotaBytes: null, usageBytes: null, caches: [] }));
    render(<StorageManagementClient />);
    expect(await screen.findByText(/لا يوجد كاش بعد/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText(/من أصل/)).toHaveTextContent('—');
  });

  it('clears a single cache and shows a success status', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'مسح الصور' }));
    await waitFor(() => expect(m.clearByName).toHaveBeenCalledWith('market-images'));
    expect(await screen.findByRole('status')).toHaveTextContent('تم مسح «الصور»');
    expect(m.collect).toHaveBeenCalledTimes(2);
  });

  it('disables clearing for an empty cache and hides it for a non-clearable one', async () => {
    await ready();
    expect(screen.getByRole('button', { name: 'مسح بيانات API' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /مسح الحزمة الأساسية/ })).toBeNull();
  });

  it('frees browsable space without a confirmation', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /تحرير مساحة دون حذف محفوظاتي/ }));
    await waitFor(() => expect(m.clearBrowsable).toHaveBeenCalled());
    expect(await screen.findByRole('status')).toHaveTextContent('دون حذف المحفوظات');
  });

  it.each([
    ['مسح المسودات المحلية', 'clearDrafts', 'تم مسح المسودات المحلية'],
    ['مسح التنزيلات', 'clearCatalogs', 'تم حذف التنزيلات المحلية'],
    ['مسح كل الكاش', 'clearAll', 'تم مسح كل الكاش'],
  ] as const)('%s asks first, then runs', async (label, fn, msg) => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}$`) }));
    expect(m[fn]).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => expect(m[fn]).toHaveBeenCalled());
    expect(await screen.findByRole('status')).toHaveTextContent(msg);
  });

  it('cancelling a confirmation does nothing', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /^مسح كل الكاش$/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'إلغاء' }));
    expect(m.clearAll).not.toHaveBeenCalled();
  });

  it('disables draft and catalog clearing when there is nothing to clear', async () => {
    m.collect.mockResolvedValue(stats({ extras: { catalogDownloads: 0, catalogBytes: 0, offlineDrafts: 0, pendingDrafts: 0 } }));
    render(<StorageManagementClient />);
    await screen.findByText('الصور');
    expect(screen.getByRole('button', { name: /^مسح المسودات المحلية$/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^مسح التنزيلات$/ })).toBeDisabled();
  });

  it('shows an error when an action fails', async () => {
    m.clearBrowsable.mockRejectedValue(new Error('x'));
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /تحرير مساحة/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('فشلت العملية');
  });

  it('refresh reloads stats', async () => {
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'تحديث الإحصائيات' }));
    await waitFor(() => expect(m.collect).toHaveBeenCalledTimes(2));
  });

  it('colours the usage bar by pressure level', async () => {
    m.collect.mockResolvedValue(stats({ usageBytes: 900 }));
    const { container } = render(<StorageManagementClient />);
    await screen.findByText('الصور');
    expect(container.querySelector('.bg-destructive.h-full, [role=progressbar] > .bg-destructive')).not.toBeNull();
  });
});
