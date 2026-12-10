/**
 * OFFLINE-ERROR-01 unit tests — the shared offline UI now rendered by every
 * route-level error boundary (root, (public), (protected), (admin), (auth),
 * ads/[id], products/[id]).
 *
 * Covers two things:
 *  1. OfflineErrorNotice itself renders the unified Arabic offline copy.
 *  2. Representative boundaries (root app/error.tsx and ads/[id]/error.tsx)
 *     pick the offline notice when the device is offline and keep their
 *     generic error UI when online.
 *
 * Connectivity is driven by mocking useOnlineStatus, the same pattern as
 * ListDataStatus.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OfflineErrorNotice } from '@/components/shared/feedback/OfflineErrorNotice';
import RootError from '@/app/error';
import AdDetailError from '@/app/(public)/ads/[id]/error';

const useOnlineStatus = vi.fn();
vi.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => useOnlineStatus(),
}));

const reportClientError = vi.fn();
vi.mock('@/lib/errorReporter', () => ({
  reportClientError: (...args: unknown[]) => reportClientError(...args),
  handleChunkLoadError: () => false,
  isChunkLoadError: () => false,
  isOfflineChunkLoadError: () => false,
}));

function makeError(): Error & { digest?: string } {
  const err = new Error('network fetch failed') as Error & { digest?: string };
  err.digest = 'abc123';
  return err;
}

describe('OfflineErrorNotice', () => {
  it('renders the unified Arabic offline copy with a retry action', () => {
    render(<OfflineErrorNotice className="min-h-[50vh]" />);

    expect(screen.getByRole('heading', { name: 'لا يتوفر اتصال بالإنترنت' })).toBeInTheDocument();
    expect(screen.getByText(/تحقّق من اتصالك بالشبكة/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'حاول مجدداً' })).toBeInTheDocument();
  });
});

describe('route error boundaries — offline vs online', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('root error.tsx shows the shared offline notice while offline', () => {
    useOnlineStatus.mockReturnValue(false);
    render(<RootError error={makeError()} reset={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'لا يتوفر اتصال بالإنترنت' })).toBeInTheDocument();
    expect(screen.queryByText('حدث خطأ غير متوقع')).not.toBeInTheDocument();
  });

  it('root error.tsx keeps the generic error UI while online', () => {
    useOnlineStatus.mockReturnValue(true);
    render(<RootError error={makeError()} reset={vi.fn()} />);

    expect(screen.getByText('حدث خطأ غير متوقع')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'لا يتوفر اتصال بالإنترنت' })).not.toBeInTheDocument();
  });

  it('ads/[id] error.tsx shows the shared offline notice while offline', () => {
    useOnlineStatus.mockReturnValue(false);
    render(<AdDetailError error={makeError()} reset={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'لا يتوفر اتصال بالإنترنت' })).toBeInTheDocument();
    expect(screen.queryByText('تعذّر تحميل الإعلان')).not.toBeInTheDocument();
  });

  it('ads/[id] error.tsx keeps its detail-specific UI while online', () => {
    useOnlineStatus.mockReturnValue(true);
    render(<AdDetailError error={makeError()} reset={vi.fn()} />);

    expect(screen.getByText('تعذّر تحميل الإعلان')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'لا يتوفر اتصال بالإنترنت' })).not.toBeInTheDocument();
  });
});
