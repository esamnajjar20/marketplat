/**
 * __tests__/unit/lib/mutationFeedback.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const toastMessage = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({
  toast: { message: toastMessage, error: toastError },
}));

const parseApiError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/errorParser', () => ({ parseApiError }));

const isDeviceOffline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline }));

import { toastMutationError } from '@/lib/mutationFeedback';

describe('toastMutationError', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a calm neutral toast for a queued action while the device is offline', () => {
    parseApiError.mockReturnValue({ queued: true, message: 'محفوظ محليًا' });
    isDeviceOffline.mockReturnValue(true);

    toastMutationError(new Error('queued'));

    expect(toastMessage).toHaveBeenCalledWith(
      'محفوظ محليًا',
      expect.objectContaining({ description: expect.stringContaining('عودة النت') }),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it('shows a red error toast for a queued-looking response while online (stale SW)', () => {
    parseApiError.mockReturnValue({ queued: true, message: 'محفوظ محليًا' });
    isDeviceOffline.mockReturnValue(false);

    toastMutationError(new Error('queued'));

    expect(toastError).toHaveBeenCalledWith('محفوظ محليًا');
    expect(toastMessage).not.toHaveBeenCalled();
  });

  it('shows a red error toast for an ordinary failure', () => {
    parseApiError.mockReturnValue({ queued: false, message: 'حدث خطأ' });
    isDeviceOffline.mockReturnValue(true);

    toastMutationError(new Error('boom'));

    expect(toastError).toHaveBeenCalledWith('حدث خطأ');
    expect(toastMessage).not.toHaveBeenCalled();
  });
});
