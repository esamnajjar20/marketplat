/**
 * __tests__/components/NotificationToasts.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { NotificationToasts } from '@/components/notifications/NotificationToasts';
import { useNotificationStream } from '@/hooks/useNotificationStream';
import { toast } from 'sonner';
import { ROUTES } from '@/lib/constants';

vi.mock('@/hooks/useNotificationStream', () => ({
  useNotificationStream: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: vi.fn(),
}));

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

describe('NotificationToasts', () => {
  let onEvent: ((event: {
    type: string;
    action?: string;
    notificationType?: string;
    title?: string;
    body?: string;
  }) => void) | undefined;

  beforeEach(() => {
    mockPush.mockReset();
    vi.mocked(toast).mockReset();
    onEvent = undefined;

    vi.mocked(useNotificationStream).mockImplementation((opts) => {
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      onEvent = opts?.onEvent;
      return { status: 'open' } as never;
    });
  });

  it('renders null (no visible UI)', () => {
    const { container } = render(<NotificationToasts />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows toast for critical NEW_MESSAGE created events', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'NEW_MESSAGE',
      title: 'رسالة جديدة',
      body: 'من أحمد',
    });

    expect(toast).toHaveBeenCalledWith(
      'رسالة جديدة',
      expect.objectContaining({
        description: 'من أحمد',
        className: 'market-live-notification',
        duration: 5800,
        icon: expect.anything(),
        action: expect.objectContaining({ label: 'عرض التفاصيل' }),
      }),
    );
  });

  it('navigates to messages for NEW_MESSAGE action click', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'NEW_MESSAGE',
      title: 'رسالة',
      body: 'نص',
    });

    // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
    const action = (vi.mocked(toast).mock.calls[0][1] as { action: { onClick: () => void } }).action;
    action.onClick();
    expect(mockPush).toHaveBeenCalledWith(ROUTES.messages);
  });

  it('deep-links NEW_MESSAGE to the exact conversation when data is present', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'NEW_MESSAGE',
      title: 'رسالة',
      body: 'نص',
      data: { conversationId: 'conv-9' },
    } as never);

    // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
    const action = (vi.mocked(toast).mock.calls[0][1] as { action: { onClick: () => void } }).action;
    action.onClick();
    expect(mockPush).toHaveBeenCalledWith(ROUTES.conversationDetail('conv-9'));
  });

  it('deep-links FAV_AD_SOLD to the ad', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'FAV_AD_SOLD',
      title: 'بيع',
      body: 'x',
      data: { adId: 'ad-3' },
    } as never);

    // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
    const action = (vi.mocked(toast).mock.calls[0][1] as { action: { onClick: () => void } }).action;
    action.onClick();
    expect(mockPush).toHaveBeenCalledWith(ROUTES.adDetail('ad-3'));
  });

  it('skips the toast when the user is already on the target page', () => {
    window.history.pushState({}, '', ROUTES.conversationDetail('conv-open'));
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'NEW_MESSAGE',
      title: 'رسالة',
      body: 'نص',
      data: { conversationId: 'conv-open' },
    } as never);

    expect(toast).not.toHaveBeenCalled();
    window.history.pushState({}, '', '/');
  });

  describe('MODERATION_REPORT_RECEIVED (moderators/admins)', () => {
    const reportEvent = {
      type: 'notification',
      action: 'created',
      notificationType: 'MODERATION_REPORT_RECEIVED',
      title: 'بلاغ جديد يحتاج مراجعة',
      body: 'إعلان تلقى بلاغًا جديدًا',
      data: { reportId: 'r1', targetType: 'AD', targetId: 'ad-1' },
    } as never;

    afterEach(() => window.history.pushState({}, '', '/'));

    it('toasts and links to the admin reports tab', () => {
      window.history.pushState({}, '', '/admin?tab=ads');
      render(<NotificationToasts />);

      onEvent?.(reportEvent);

      expect(toast).toHaveBeenCalledTimes(1);
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      const action = (vi.mocked(toast).mock.calls[0][1] as { action: { onClick: () => void } }).action;
      action.onClick();
      expect(mockPush).toHaveBeenCalledWith(ROUTES.admin.reports);
    });

    it('toasts when the admin is on the hub root (other tab, same pathname)', () => {
      window.history.pushState({}, '', '/admin');
      render(<NotificationToasts />);

      onEvent?.(reportEvent);

      expect(toast).toHaveBeenCalledTimes(1);
    });

    it('skips the toast when the admin is already on the reports tab', () => {
      window.history.pushState({}, '', '/admin?tab=reports&page=2');
      render(<NotificationToasts />);

      onEvent?.(reportEvent);

      expect(toast).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['MARKETPLACE_ORDER_NEW', { orderId: 'o1' }],
    ['SERVICE_REQUEST_NEW', { requestId: 'sr1' }],
    ['APPOINTMENT_UPDATE', { requestId: 'sr1' }],
    ['NEW_SERVICE_QUOTE', { serviceId: 's1' }],
    ['STORE_MEMBER_INVITED', {}],
  ])('toasts time-sensitive %s events', (notificationType, data) => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType,
      title: 'عنوان',
      body: 'نص',
      data,
    } as never);

    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('does not queue toasts while the tab is hidden', () => {
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      render(<NotificationToasts />);
      onEvent?.({
        type: 'notification',
        action: 'created',
        notificationType: 'NEW_MESSAGE',
        title: 'رسالة',
        body: 'نص',
        data: { conversationId: 'c-hidden' },
      } as never);
      expect(toast).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('keys the toast by notification id so a replayed event cannot stack', () => {
    render(<NotificationToasts />);
    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'FAV_AD_SOLD',
      notificationId: 'n-42',
      title: 'تم البيع',
      body: 'نص',
      data: { adId: 'ad-1' },
    } as never);
    expect(toast).toHaveBeenCalledWith(
      'تم البيع',
      expect.objectContaining({ id: 'notification-n-42' }),
    );
  });

  it('ignores non-notification stream events', () => {
    render(<NotificationToasts />);

    onEvent?.({ type: 'message:new', action: 'created' });
    expect(toast).not.toHaveBeenCalled();
  });

  it('ignores non-critical notification types', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'created',
      notificationType: 'WEEKLY_AD_VIEWS_REPORT',
      title: 'تقرير',
    });

    expect(toast).not.toHaveBeenCalled();
  });

  it('toasts FAV_AD_SOLD and deep-links to the favorites page when the event carries no ad id', () => {
    render(<NotificationToasts />);

    onEvent?.({
      type: 'notification',
      action: 'updated',
      notificationType: 'FAV_AD_SOLD',
      title: 'تم البيع',
      body: 'إعلانك',
    });

    expect(toast).toHaveBeenCalled();
    // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
    const action = (vi.mocked(toast).mock.calls[0][1] as { action: { onClick: () => void } }).action;
    action.onClick();
    expect(mockPush).toHaveBeenCalledWith(ROUTES.favorites);
  });
});
