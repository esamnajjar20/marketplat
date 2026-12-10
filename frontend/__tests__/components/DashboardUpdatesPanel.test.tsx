/**
 * __tests__/components/DashboardUpdatesPanel.test.tsx
 *
 * Pins: the retry control in the notifications error branch is a real
 * shared Button (not a bare text button), and an unread notification
 * exposes an accessible "غير مقروء" label (the visual dot alone was a
 * span whose aria-label was never announced without a role).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { DashboardUpdatesPanel } from '@/components/profile/DashboardUpdatesPanel';
import { useMyNotifications, useUnreadNotificationCount } from '@/hooks/queries/useNotifications';

vi.mock('@/hooks/queries/useNotifications', () => ({
  useMyNotifications: vi.fn(),
  useUnreadNotificationCount: vi.fn(),
}));
vi.mock('@/hooks/mutations/useNotificationMutations', () => ({
  useMarkNotificationRead: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/components/profile/SellerTodayTasks', () => ({ SellerTodayTasks: () => null }));
vi.mock('@/components/profile/RecentActivityFeed', () => ({ RecentActivityFeed: () => null }));

const mockUseMyNotifications = vi.mocked(useMyNotifications);
const mockUseUnreadNotificationCount = vi.mocked(useUnreadNotificationCount);

const unreadNotification = {
  id: 'n1',
  type: 'AD_APPROVED',
  title: 'تمت الموافقة على إعلانك',
  body: 'إعلانك أصبح ظاهراً للجميع',
  createdAt: new Date().toISOString(),
  readAt: null,
};

describe('DashboardUpdatesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseUnreadNotificationCount.mockReturnValue({ data: 0 } as never);
  });

  it('exposes an accessible unread label for unread notifications', async () => {
    mockUseMyNotifications.mockReturnValue({
      data: { items: [unreadNotification] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    const user = setupUser();
    render(<DashboardUpdatesPanel />);
    await user.click(screen.getByRole('button', { name: /التحديثات والنشاط/ }));
    expect(await screen.findByText('غير مقروء')).toBeInTheDocument();
  });

  it('shows a retry button in the error branch and calls refetch', async () => {
    const refetch = vi.fn();
    mockUseMyNotifications.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as never);
    const user = setupUser();
    render(<DashboardUpdatesPanel />);
    await user.click(screen.getByRole('button', { name: /التحديثات والنشاط/ }));
    const retry = await screen.findByRole('button', { name: 'إعادة المحاولة' });
    fireEvent.click(retry);
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
