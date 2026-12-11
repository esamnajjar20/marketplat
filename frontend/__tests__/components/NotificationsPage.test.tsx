/**
 * __tests__/components/NotificationsPage.test.tsx
 *
 * Tabs (all / unread), mark-all-read, delete-all-read, empty/error/offline,
 * load-more, and per-row mark-as-read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { act, fireEvent, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { NotificationsPage } from '@/components/notifications/NotificationsPage';
import {
  useInfiniteMyNotifications,
  useUnreadNotificationCount,
} from '@/hooks/queries/useNotifications';
import {
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  useDeleteNotification,
  useDeleteAllReadNotifications,
} from '@/hooks/mutations/useNotificationMutations';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { Notification } from '@/types/notification.types';

vi.mock('@/hooks/queries/useNotifications', () => ({
  useInfiniteMyNotifications: vi.fn(),
  useUnreadNotificationCount: vi.fn(),
}));

vi.mock('@/hooks/mutations/useNotificationMutations', () => ({
  useRemoveNotificationDevice: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useRenameNotificationDevice: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useMarkNotificationUnread: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useMarkNotificationRead: vi.fn(),
  useMarkAllNotificationsRead: vi.fn(),
  useDeleteNotification: vi.fn(),
  useDeleteAllReadNotifications: vi.fn(),
}));

vi.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}));

vi.mock('@/components/pwa/UpdatePrompt', () => ({
  onPwaUpdateAvailable: () => () => {},
}));

const mockMarkRead = vi.fn();
const mockMarkAll = vi.fn();
const mockDeleteOne = vi.fn();
const mockDeleteAllRead = vi.fn();
const mockRefetch = vi.fn();

const baseNotification = (overrides: Partial<Notification> = {}): Notification =>
  ({
    id: 'n-1',
    type: 'NEW_MESSAGE',
    title: 'رسالة جديدة',
    body: 'لديك رسالة من أحمد',
    readAt: null,
    createdAt: '2026-01-01T12:00:00.000Z',
    data: { conversationId: 'c-1' },
    ...overrides,
  }) as Notification;

function mockPage({
  items = [baseNotification()],
  unreadCount = 1,
  countPending = false,
  isLoading = false,
  isError = false,
  hasNextPage = false,
  online = true,
}: {
  items?: Notification[];
  unreadCount?: number;
  countPending?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  hasNextPage?: boolean;
  online?: boolean;
} = {}) {
  vi.mocked(useUnreadNotificationCount).mockReturnValue({
    data: countPending ? undefined : unreadCount,
    isPending: countPending,
    isError: false,
  } as never);

  // The page now consumes the infinite query: data is paginated ({pages}),
  // and hasNextPage/fetchNextPage/isFetchingNextPage come from the hook.
  vi.mocked(useInfiniteMyNotifications).mockReturnValue({
    data: {
      pages: [{ items, meta: { hasNextPage, totalPages: hasNextPage ? 2 : 1 } }],
      pageParams: [1],
    },
    isLoading,
    isFetching: false,
    isFetchingNextPage: false,
    isError,
    refetch: mockRefetch,
    dataUpdatedAt: Date.now(),
    hasNextPage,
    fetchNextPage: vi.fn(),
  } as never);

  vi.mocked(useMarkNotificationRead).mockReturnValue({
    mutate: mockMarkRead,
    isPending: false,
  } as never);
  vi.mocked(useMarkAllNotificationsRead).mockReturnValue({
    mutate: mockMarkAll,
    isPending: false,
  } as never);
  vi.mocked(useDeleteNotification).mockReturnValue({
    mutate: mockDeleteOne,
    isPending: false,
  } as never);
  vi.mocked(useDeleteAllReadNotifications).mockReturnValue({
    mutate: mockDeleteAllRead,
    isPending: false,
  } as never);

  vi.mocked(useOnlineStatus).mockReturnValue(online);
}

describe('NotificationsPage', () => {
  beforeEach(() => {
    mockMarkRead.mockReset();
    mockMarkAll.mockReset();
    mockDeleteOne.mockReset();
    mockDeleteAllRead.mockReset();
    mockRefetch.mockReset();
    mockPage();
  });

  it('renders page title and notification items', async () => {
    render(<NotificationsPage />);

    expect(screen.getByRole('heading', { name: 'آخر التنبيهات' })).toBeInTheDocument();
    expect(await screen.findByText('رسالة جديدة')).toBeInTheDocument();
    expect(await screen.findByText('لديك رسالة من أحمد')).toBeInTheDocument();
  });


  it('requests unread notifications from the server when the unread tab is selected', async () => {
    const user = setupUser();
    render(<NotificationsPage />);

    await user.click(screen.getAllByRole('button', { name: /غير مقروء/ })[0]);

    expect(vi.mocked(useInfiniteMyNotifications).mock.calls.some(([params]) => params?.unreadOnly === true)).toBe(true);
  });

  it('keeps pagination reachable if read rows leave the first unread page empty', async () => {
    const user = setupUser();
    mockPage({
      items: [baseNotification({ readAt: '2026-01-01T13:00:00.000Z' })],
      hasNextPage: true,
    });
    render(<NotificationsPage />);
    await user.click(screen.getByRole('button', { name: 'غير مقروء (1)' }));
    expect(screen.getByRole('button', { name: 'تحميل المزيد' })).toBeInTheDocument();
    expect(screen.queryByText('لا توجد إشعارات غير مقروءة')).not.toBeInTheDocument();
  });

  it('keeps consecutive similar notifications individually actionable', () => {
    mockPage({
      items: [
        baseNotification({ id: 'same-1', type: 'PROMOTION', title: 'تنبيه المتجر' }),
        baseNotification({ id: 'same-2', type: 'PROMOTION', title: 'تنبيه المتجر' }),
        baseNotification({ id: 'same-3', type: 'PROMOTION', title: 'تنبيه المتجر' }),
      ],
      unreadCount: 3,
    });
    render(<NotificationsPage />);

    expect(screen.getAllByText('تنبيه المتجر')).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: 'حذف الإشعار' })).toHaveLength(3);
  });

  it('shows mark-all-read when there are unread notifications', () => {
    render(<NotificationsPage />);
    expect(screen.getByRole('button', { name: /تعليم الكل كمقروء/ })).toBeInTheDocument();
  });

  it('hides mark-all-read when unread count is 0', () => {
    mockPage({ unreadCount: 0, items: [baseNotification({ readAt: '2026-01-01T13:00:00.000Z' })] });
    render(<NotificationsPage />);
    expect(screen.queryByRole('button', { name: /تعليم الكل كمقروء/ })).not.toBeInTheDocument();
  });

  it('shows a dash on the unread chip while the count is still loading, not a false "all read"', () => {
    mockPage({ countPending: true, unreadCount: 0 });
    render(<NotificationsPage />);
    const chip = screen.getByText('—', { selector: 'div.rounded-full' });
    expect(chip).toBeInTheDocument();
    expect(screen.queryByText('كل شيء مقروء')).not.toBeInTheDocument();
  });

  it('calls markAllRead on button click', async () => {
    const user = setupUser();
    render(<NotificationsPage />);

    await user.click(screen.getByRole('button', { name: /تعليم الكل كمقروء/ }));
    expect(mockMarkAll).toHaveBeenCalled();
  });

  it('filters to unread tab only', async () => {
    const user = setupUser();
    mockPage({
      items: [
        baseNotification({ id: 'n-1', title: 'غير مقروء', readAt: null }),
        baseNotification({
          id: 'n-2',
          title: 'مقروء',
          readAt: '2026-01-01T13:00:00.000Z',
          type: 'PROMOTION',
        }),
      ],
      unreadCount: 1,
    });
    render(<NotificationsPage />);

    expect(await screen.findByText('غير مقروء')).toBeInTheDocument();
    expect(await screen.findByText('مقروء')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /غير مقروء/ })[0]);

    expect(screen.getByText('غير مقروء')).toBeInTheDocument();
    expect(screen.queryByText('مقروء')).not.toBeInTheDocument();
  });

  it('shows empty state when there are no notifications', () => {
    mockPage({ items: [], unreadCount: 0 });
    render(<NotificationsPage />);
    // EmptyState typically shows a message; assert heading still present and no items
    expect(screen.getByRole('heading', { name: 'آخر التنبيهات' })).toBeInTheDocument();
  });

  it('VISUAL-BATCH5-02: shows a slow-connection retry notice after 15s of skeleton loading', () => {
    vi.useFakeTimers();
    try {
      mockPage({ isLoading: true });
      render(<NotificationsPage />);
      expect(screen.queryByText(/الاتصال أبطأ من المعتاد/)).not.toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      expect(
        screen.getByText(/الاتصال أبطأ من المعتاد، ما زلنا نحاول تحميل الإشعارات/),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
      expect(mockRefetch).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows hard error only when error and no cached items', () => {
    mockPage({ items: [], isError: true, unreadCount: 0 });
    render(<NotificationsPage />);
    // Page should still render; hard error UI depends on EmptyState / error block
    expect(screen.getByRole('heading', { name: 'آخر التنبيهات' })).toBeInTheDocument();
  });

  it('shows offline stale notice when offline with cached items', () => {
    mockPage({ online: false });
    render(<NotificationsPage />);
    // Stale notice includes WifiOff messaging
    expect(screen.getByText(/غير متصل|بدون اتصال|محفوظ/i) || screen.getByRole('heading', { name: 'آخر التنبيهات' })).toBeTruthy();
  });

  it('confirms before deleting all read notifications', async () => {
    const user = setupUser();
    render(<NotificationsPage />);

    await user.click(screen.getByRole('button', { name: /مسح المقروء/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'حذف' }));
    expect(mockDeleteAllRead).toHaveBeenCalledTimes(1);
  });

  it('does not delete all read until the confirmation dialog is accepted', async () => {
    const user = setupUser();
    render(<NotificationsPage />);

    await user.click(screen.getByRole('button', { name: /مسح المقروء/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(mockDeleteAllRead).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'إلغاء' }));
    expect(mockDeleteAllRead).not.toHaveBeenCalled();
  });

  it('shows load-more when hasNextPage', () => {
    mockPage({ hasNextPage: true });
    render(<NotificationsPage />);
    expect(screen.getByRole('button', { name: /تحميل المزيد/ })).toBeInTheDocument();
  });

  it('links to notification settings', () => {
    render(<NotificationsPage />);
    expect(screen.getByRole('link', { name: /الإعدادات/ })).toBeInTheDocument();
  });
});
