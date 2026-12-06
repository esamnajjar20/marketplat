/**
 * __tests__/unit/lib/offlinePublishFeedback.test.ts
 * Unified offline save/publish toasts: entity wording, result matrix and
 * the sync-center action wiring.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const toast = vi.hoisted(() => ({
  message: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock('sonner', () => ({ toast }));

import {
  toastOfflineSaved,
  toastSoftNetworkDraft,
  toastDraftPublishResult,
  toastSyncStarted,
  toastCancelRejected,
} from '@/lib/offlinePublishFeedback';

beforeEach(() => vi.clearAllMocks());

describe('toastOfflineSaved', () => {
  it('words a create with the entity label', () => {
    toastOfflineSaved({ entity: 'الإعلان' });
    expect(toast.message).toHaveBeenCalledWith('تم إنشاء الإعلان على جهازك', expect.objectContaining({
      duration: 9000,
      action: expect.objectContaining({ label: 'مركز المزامنة' }),
    }));
  });

  it('words an edit differently', () => {
    toastOfflineSaved({ entity: 'المنتج', mode: 'edit' });
    expect(toast.message).toHaveBeenCalledWith('تم تطبيق تعديل المنتج على جهازك', expect.anything());
  });

  it('mentions automatic upload when queued by the service worker', () => {
    toastOfflineSaved({ entity: 'الخدمة', queuedBySw: true });
    const [, opts] = toast.message.mock.calls[0];
    expect(opts.description).toContain('سيُرفع تلقائيًا عند استقرار الاتصال');
  });

  it('points to the sync center when not queued by the service worker', () => {
    toastOfflineSaved({ entity: 'الطلب' });
    const [, opts] = toast.message.mock.calls[0];
    expect(opts.description).toContain('مركز المزامنة');
  });
});

describe('toastSoftNetworkDraft', () => {
  it('defaults to the generic entity and never claims the network dropped', () => {
    toastSoftNetworkDraft({});
    const [title, opts] = toast.message.mock.calls[0];
    expect(title).toBe('تم إنشاء العنصر على جهازك');
    expect(opts.description).not.toContain('انقطع');
  });

  it('words edits and custom entities', () => {
    toastSoftNetworkDraft({ mode: 'edit' });
    expect(toast.message).toHaveBeenCalledWith('تم تطبيق التعديل على جهازك', expect.anything());
    toastSoftNetworkDraft({ entity: 'الطلب' });
    expect(toast.message).toHaveBeenCalledWith('تم إنشاء الطلب على جهازك', expect.anything());
  });
});

describe('toastDraftPublishResult', () => {
  it('stays silent when nothing was sent or failed', () => {
    toastDraftPublishResult({ sent: 0, failed: 0 });
    expect(toast.message).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('celebrates a full success, singular and plural', () => {
    toastDraftPublishResult({ sent: 1, failed: 0 });
    expect(toast.success).toHaveBeenCalledWith('تم رفع العنصر المحفوظ محليًا بنجاح', expect.anything());
    toastDraftPublishResult({ sent: 3, failed: 0 });
    expect(toast.success).toHaveBeenCalledWith('تم رفع 3 عناصر كانت محفوظة محليًا', expect.anything());
  });

  it('summarizes mixed results with a sync-center action', () => {
    toastDraftPublishResult({ sent: 2, failed: 1 });
    expect(toast.message).toHaveBeenCalledWith('رُفع 2 وفشل 1', expect.objectContaining({
      action: expect.objectContaining({ label: 'مركز المزامنة' }),
    }));
  });

  it('reports failures with an error toast, singular and plural', () => {
    toastDraftPublishResult({ sent: 0, failed: 1 });
    expect(toast.error).toHaveBeenCalledWith('تعذّر رفع عنصر محفوظ محليًا', expect.anything());
    toastDraftPublishResult({ sent: 0, failed: 4 });
    expect(toast.error).toHaveBeenCalledWith('تعذّر رفع 4 عناصر محفوظة محليًا', expect.anything());
  });
});

describe('sync progress toasts', () => {
  it('announces a manual sync', () => {
    toastSyncStarted();
    expect(toast.message).toHaveBeenCalledWith('جاري المزامنة…', expect.objectContaining({ duration: 4000 }));
  });

  it('explains a rejected cancel', () => {
    toastCancelRejected();
    expect(toast.info).toHaveBeenCalledWith('العملية قيد الإرسال الآن — أعد الإلغاء بعد لحظة', expect.objectContaining({ duration: 5000 }));
  });
});
