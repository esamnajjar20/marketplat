/**
 * readBatchRouter unit coverage (coverage batch 5).
 */
import { createReadBatchHandler } from '../../src/shared/http/readBatchRouter';
import { sendApiError } from '../../src/shared/errors/errorResponse';

jest.mock('../../src/shared/errors/errorResponse', () => ({ sendApiError: jest.fn() }));
jest.mock('../../src/shared/errors/errorCodes', () => ({ ErrorCode: { BAD_REQUEST: 'BAD_REQUEST' } }));

const sendError = sendApiError as jest.Mock;

type Handler = ReturnType<typeof createReadBatchHandler>;

const makeReq = (body: unknown) => ({ body, headers: {}, method: 'POST' }) as never;
const makeRes = () => {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    payload: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    json(value: unknown) {
      this.payload = value;
      return this;
    },
  };
  return res;
};

/** Router stub: resolves each child based on its url. */
const routerWith = (
  behavior: (child: { url: string; method: string; query: Record<string, unknown>; body: unknown }, res: {
    status: (c: number) => unknown;
    json: (v: unknown) => unknown;
    setHeader: (n: string, v: string) => unknown;
  }) => { threw?: unknown } | void
) =>
  ({
    handle: (child: never, res: never, next: (err?: unknown) => void) => {
      try {
        const out = behavior(child, res);
        next(out?.threw);
      } catch (err) {
        next(err);
      }
    },
  }) as never;

const run = async (handler: Handler, body: unknown, res = makeRes()) => {
  // createReadBatchHandler returns an async handler typed as RequestHandler (void)
  await Promise.resolve(handler(makeReq(body), res as never, (() => {}) as never));
  return res;
};

describe('createReadBatchHandler envelope validation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects non-array, empty and oversized batches', async () => {
    const handler = createReadBatchHandler(routerWith(() => {}) );
    for (const body of [{}, { requests: [] }, { requests: new Array(9).fill({ id: 'x', url: '/ads' }) }]) {
      await run(handler, body);
    }
    expect(sendError).toHaveBeenCalledTimes(3);
    expect(sendError.mock.calls[0][2]).toBe(400);
  });

  it('rejects malformed items, non-object params and duplicate ids', async () => {
    const handler = createReadBatchHandler(routerWith(() => {}) );
    await run(handler, { requests: [{ id: 'a', url: '/ads', params: ['x'] }] });
    await run(handler, {
      requests: [
        { id: 'dup', url: '/ads' },
        { id: 'dup', url: '/users' },
      ],
    });
    await run(handler, { requests: ['nope'] });
    expect(sendError).toHaveBeenCalledTimes(3);
  });

  it('only allows allowlisted relative GET paths', async () => {
    const handler = createReadBatchHandler(routerWith(() => {}) );
    const bad = [
      'https://evil.example/ads',
      '//evil.example/ads',
      '/auth/login',
      '/batch',
      '/batch/x',
      '/ads/../../etc',
      '/ads\\x',
      '/admin/secret',
      '',
      'not-a-path',
    ];
    for (const url of bad) {
      await run(handler, { requests: [{ id: '1', url }] });
    }
    expect(sendError).toHaveBeenCalledTimes(bad.length);

    sendError.mockClear();
    const res = await run(handler, { requests: [{ id: '1', url: '/ads/123' }] });
    expect(sendError).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });
});

describe('createReadBatchHandler subrequests', () => {
  beforeEach(() => jest.clearAllMocks());

  it('dispatches children as GET with parsed query and empty body', async () => {
    const seen: Array<{ url: string; method: string; query: Record<string, unknown>; body: unknown }> = [];
    const handler = createReadBatchHandler(
      routerWith((child, res) => {
        seen.push(child);
        (res.status(200) as { json: (v: unknown) => void }).json({ ok: true });
      })
    );
    const res = await run(handler, {
      requests: [{ id: 'a', url: '/ads/1', params: { city: 'غزة', skip: null, tag: ['x', 'y'] } }],
    });
    expect(seen[0].method).toBe('GET');
    expect(seen[0].body).toEqual({});
    // URLSearchParams collapse: repeated params keep the last value in the child's query
    expect(seen[0].query).toMatchObject({ city: 'غزة', tag: 'y' });
    expect(seen[0].query.skip).toBeUndefined();

    const payload = res.payload as { data: { responses: Record<string, { status: number; body: unknown }> } };
    expect(payload.data.responses.a).toMatchObject({ status: 200, body: { ok: true } });
    expect(res.headers['X-App-Batch-Size']).toBe('1');
  });

  it('passes through 4xx errors with their message and hides 5xx internals', async () => {
    const handler = createReadBatchHandler(
      routerWith(child => {
        if (child.url.startsWith('/ads')) return { threw: { statusCode: 404, message: 'Ad not found' } };
        return { threw: new Error('db connection string leaked') };
      })
    );
    const res = await run(handler, {
      requests: [
        { id: 'missing', url: '/ads/nope' },
        { id: 'boom', url: '/users/me' },
      ],
    });
    const payload = res.payload as {
      data: { responses: Record<string, { status: number; error: string }> };
    };
    expect(payload.data.responses.missing).toEqual({ status: 404, error: 'Ad not found' });
    expect(payload.data.responses.boom).toEqual({ status: 500, error: 'Batched request failed.' });
  });

  it('returns 504 for a route that never responds', async () => {
    const handler = createReadBatchHandler({ handle: () => {} } as never); // route never responds, never calls next
    const res = await run(handler, { requests: [{ id: 'slow', url: '/ads' }] });
    const payload = res.payload as {
      data: { responses: Record<string, { status: number }> };
    };
    expect(payload.data.responses.slow.status).toBe(504);
  }, 10000);
});
