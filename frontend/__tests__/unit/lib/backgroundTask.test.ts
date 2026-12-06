import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  reporterUrl: 'https://example.com/report' as string | null,
  fetches: [] as Array<{ url: string; body: Record<string, unknown> }>,
  warns: [] as unknown[],
}));

vi.mock('@/lib/errorReporterUrl', () => ({
  resolveErrorReporterUrl: vi.fn(() => h.reporterUrl),
}));

import { reportBackgroundFailure } from '@/lib/backgroundTask';

beforeEach(() => {
  h.reporterUrl = 'https://example.com/report';
  h.fetches = [];
  h.warns = [];
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => h.warns.push(args));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    h.fetches.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status: 200 });
  }));
});

describe('reportBackgroundFailure', () => {
  it('posts a normalized warning payload to the reporter', async () => {
    reportBackgroundFailure('lib/x.ts', new Error('boom'), { op: 'save' });
    expect(h.fetches).toHaveLength(1);
    const { url, body } = h.fetches[0];
    expect(url).toBe('https://example.com/report');
    expect(body).toMatchObject({
      level: 'warning',
      type: 'background_task_failure',
      context: 'lib/x.ts',
      message: 'boom',
      service: 'marketplace-frontend',
    });
    expect(body.meta).toEqual({ op: 'save' });
    expect(typeof body.timestamp).toBe('string');
    expect(typeof body.stack).toBe('string');
  });

  it('stringifies non-Error values', () => {
    reportBackgroundFailure('ctx', 'plain failure');
    expect(h.fetches[0].body).toMatchObject({ message: 'plain failure' });
    expect(h.fetches[0].body.stack).toBeUndefined();
  });

  it('always logs to console.warn even without a reporter', () => {
    h.reporterUrl = null;
    reportBackgroundFailure('ctx', new Error('x'));
    expect(h.warns).toHaveLength(1);
    expect(h.fetches).toHaveLength(0);
  });

  it('includes the current page URL when available', () => {
    reportBackgroundFailure('ctx', new Error('x'));
    expect(h.fetches[0].body.url).toBe(window.location.href);
  });

  it('swallows reporter network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    expect(() => reportBackgroundFailure('ctx', new Error('x'))).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});
