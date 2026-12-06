/**
 * __tests__/unit/lib/globalErrorHandlers.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const reporter = vi.hoisted(() => ({
  reportClientError: vi.fn(),
  isChunkLoadError: vi.fn().mockReturnValue(false),
  handleChunkLoadError: vi.fn().mockReturnValue(true),
}));
vi.mock('@/lib/errorReporter', () => reporter);

import { installGlobalErrorHandlers } from '@/lib/globalErrorHandlers';

installGlobalErrorHandlers();
// A second install is a documented no-op (StrictMode double-mount).
installGlobalErrorHandlers();

const fireError = (error: unknown, init: Partial<ErrorEventInit> = {}) => {
  window.dispatchEvent(
    new ErrorEvent('error', { error, message: (error as Error)?.message, ...init }),
  );
};

const fireRejection = (reason: unknown) => {
  const event = new Event('unhandledrejection') as Event & { reason: unknown };
  event.reason = reason;
  window.dispatchEvent(event);
};

describe('installGlobalErrorHandlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports a real uncaught error with its source location', () => {
    fireError(new Error('sync boom'), { filename: 'app.js', lineno: 12, colno: 3 });
    expect(reporter.reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'sync boom' }),
      expect.objectContaining({ source: 'window.error', filename: 'app.js', lineno: 12 }),
    );
  });

  it('ignores resource-load failures (no event.error)', () => {
    fireError(undefined);
    expect(reporter.reportClientError).not.toHaveBeenCalled();
  });

  it('dedupes an identical signature inside the 5s window', () => {
    fireError(new Error('dedup me'));
    fireError(new Error('dedup me'));
    expect(reporter.reportClientError).toHaveBeenCalledTimes(1);
  });

  it('routes chunk-load errors to recovery instead of reporting', () => {
    reporter.isChunkLoadError.mockReturnValueOnce(true);
    const err = new Error('Loading chunk 42 failed');
    fireError(err);
    expect(reporter.handleChunkLoadError).toHaveBeenCalledWith(err);
    expect(reporter.reportClientError).not.toHaveBeenCalled();
  });

  it('filters abort and network-transport errors on both paths', () => {
    fireError(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    fireRejection(Object.assign(new Error('The user aborted a request'), { name: 'AbortError' }));
    fireError(Object.assign(new TypeError('Failed to fetch')));
    fireRejection(Object.assign(new TypeError('Load failed'), { message: 'Load failed' }));
    fireRejection(Object.assign(new TypeError('NetworkError when attempting to fetch resource')));
    fireRejection(Object.assign(new TypeError('Network request failed')));
    expect(reporter.reportClientError).not.toHaveBeenCalled();
  });

  it('ignores empty and Event rejections', () => {
    fireRejection(undefined);
    fireRejection(null);
    fireRejection(new Event('click'));
    expect(reporter.reportClientError).not.toHaveBeenCalled();
  });

  it('wraps non-Error rejection reasons and preserves the raw value', () => {
    fireRejection({ status: 403 });
    expect(reporter.reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Unhandled promise rejection' }),
      expect.objectContaining({ source: 'window.unhandledrejection', rawReason: '[object Object]' }),
    );
  });

  it('keeps a string rejection message on the wrapped error', () => {
    fireRejection('plain string failure');
    expect(reporter.reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'plain string failure' }),
      expect.objectContaining({ rawReason: 'plain string failure' }),
    );
  });

  it('reports a real Error rejection as-is without rawReason', () => {
    const err = new Error('async boom');
    fireRejection(err);
    expect(reporter.reportClientError).toHaveBeenCalledWith(
      err,
      expect.objectContaining({ source: 'window.unhandledrejection', rawReason: undefined }),
    );
  });

  it('recovers chunk errors arriving as rejections', () => {
    reporter.isChunkLoadError.mockReturnValueOnce(true);
    const err = new Error('ChunkLoadError');
    fireRejection(err);
    expect(reporter.handleChunkLoadError).toHaveBeenCalledWith(err);
    expect(reporter.reportClientError).not.toHaveBeenCalled();
  });
});
