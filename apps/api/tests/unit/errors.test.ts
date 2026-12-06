import { AppError } from '../../src/shared/errors/AppError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { ConflictError } from '../../src/shared/errors/ConflictError';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import { ServiceUnavailableError } from '../../src/shared/errors/ServiceUnavailableError';
import { TooManyRequestsError } from '../../src/shared/errors/TooManyRequestsError';
import { UnauthorizedError } from '../../src/shared/errors/UnauthorizedError';
import { ErrorCode } from '../../src/shared/errors/errorCodes';
import { buildApiErrorBody, sendApiError } from '../../src/shared/errors/errorResponse';

describe('AppError subclasses', () => {
  const cases: Array<[new () => AppError, number]> = [
    [BadRequestError, 400],
    [UnauthorizedError, 401],
    [ForbiddenError, 403],
    [NotFoundError, 404],
    [ConflictError, 409],
    [TooManyRequestsError, 429],
    [ServiceUnavailableError, 503],
  ];

  it.each(cases)('%p defaults to status %i and is operational', (Ctor, status) => {
    const err = new Ctor();
    expect(err.statusCode).toBe(status);
    expect(err.isOperational).toBe(true);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
    expect(err.message.length).toBeGreaterThan(0);
  });

  it('carries code and meta through to the AppError base', () => {
    const err = new BadRequestError('bad', 'SOME_CODE', { limit: 5 });
    expect(err.code).toBe('SOME_CODE');
    expect(err.meta).toEqual({ limit: 5 });
  });

  it('keeps prototype so instanceof works after transpilation', () => {
    expect(new NotFoundError() instanceof NotFoundError).toBe(true);
  });

  it('AppError defaults isOperational to true and allows overriding', () => {
    expect(new AppError('x', 500).isOperational).toBe(true);
    expect(new AppError('x', 500, undefined, undefined, false).isOperational).toBe(false);
  });
});

describe('ErrorCode registry', () => {
  it('has values equal to their keys (code text is the contract)', () => {
    for (const [key, value] of Object.entries(ErrorCode)) {
      expect(value).toBe(key);
    }
  });

  it('has no duplicate code values', () => {
    const values = Object.values(ErrorCode);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe('buildApiErrorBody', () => {
  const req = {} as Parameters<typeof buildApiErrorBody>[0];

  it('builds the minimal body', () => {
    expect(buildApiErrorBody(req, 400, 'BAD_REQUEST', 'nope')).toEqual({
      success: false,
      message: 'nope',
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
  });

  it('includes requestId only when present', () => {
    const withId = { requestId: 'req-1' } as Parameters<typeof buildApiErrorBody>[0];
    expect(buildApiErrorBody(withId, 400, 'BAD_REQUEST', 'nope').requestId).toBe('req-1');
    expect(buildApiErrorBody(req, 400, 'BAD_REQUEST', 'nope')).not.toHaveProperty('requestId');
  });

  it('includes meta, errors and errorMeta only when provided', () => {
    const body = buildApiErrorBody(req, 422, 'VALIDATION_ERROR', 'bad', { field: 'x' }, { name: ['required'] }, { name: [{ code: 'C' }] });
    expect(body.meta).toEqual({ field: 'x' });
    expect(body.errors).toEqual({ name: ['required'] });
    expect(body.errorMeta).toEqual({ name: [{ code: 'C' }] });
  });
});

describe('sendApiError', () => {
  const makeRes = () => {
    const res: {
      locals: Record<string, unknown>;
      headers: Record<string, string>;
      statusCode?: number;
      body?: unknown;
      setHeader: (k: string, v: string) => void;
      status: (n: number) => typeof res;
      json: (b: unknown) => typeof res;
    } = {
      locals: {},
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(n) { this.statusCode = n; return this; },
      json(b) { this.body = b; return this; },
    };
    return res;
  };
  const req = { requestId: 'r1' } as Parameters<typeof sendApiError>[0];

  it('sets status, json body, locals.errorCode and requestId', () => {
    const res = makeRes();
    sendApiError(req, res as never, 404, 'RESOURCE_NOT_FOUND', 'missing');
    expect(res.statusCode).toBe(404);
    expect(res.locals.errorCode).toBe('RESOURCE_NOT_FOUND');
    expect(res.body).toMatchObject({ success: false, statusCode: 404, requestId: 'r1' });
  });

  it('sets Retry-After from meta.retryAfterSeconds (rounded up)', () => {
    const res = makeRes();
    sendApiError(req, res as never, 429, 'RATE_LIMIT_EXCEEDED', 'slow down', { retryAfterSeconds: 12.2 });
    expect(res.headers['Retry-After']).toBe('13');
  });

  it('omits Retry-After for missing, negative or non-finite values', () => {
    for (const meta of [undefined, { retryAfterSeconds: -1 }, { retryAfterSeconds: NaN }, { retryAfterSeconds: '5' }]) {
      const res = makeRes();
      sendApiError(req, res as never, 429, 'RATE_LIMIT_EXCEEDED', 'slow down', meta as never);
      expect(res.headers['Retry-After']).toBeUndefined();
    }
  });
});
