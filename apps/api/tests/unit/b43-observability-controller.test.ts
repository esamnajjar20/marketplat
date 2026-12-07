import { observabilityController as C, sanitizeClientErrorContext as ctx, sanitizeDiagnosticText as txt, sanitizeClientUrl as url } from '../../src/modules/platform/observability/observability.controller';
import { logger } from '../../src/shared/observability/logger';
import { clientErrorSchema } from '../../src/modules/platform/observability/observability.validation';

jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/shared/http/getClientIp', () => ({ getClientIp: jest.fn(() => '1.2.3.4') }));
jest.mock('../../src/modules/platform/observability/observability.validation', () => ({ clientErrorSchema: { parse: jest.fn() } }));

const parse = clientErrorSchema.parse as jest.Mock;
const mkRes = () => { const r: any = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

describe('sanitizeClientErrorContext', () => {
  it('redacts credential-like keys at any depth', () => {
    const out: any = ctx({ password: 'x', Authorization: 'y', nested: { api_key: 'z', refreshToken: 'q', ok: 1 }, 'access-token': 'a', cookie: 'c' });
    expect(out.password).toBe('[redacted]'); expect(out.Authorization).toBe('[redacted]');
    expect(out.nested).toEqual({ api_key: '[redacted]', refreshToken: '[redacted]', ok: 1 });
    expect(out['access-token']).toBe('[redacted]'); expect(out.cookie).toBe('[redacted]');
  });
  it('truncates beyond depth 5', () => {
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    expect(JSON.stringify(ctx(deep))).toContain('[truncated]');
  });
  it('caps arrays at 50 and objects at 100 keys', () => {
    expect((ctx(Array.from({ length: 80 }, (_, i) => i)) as any[]).length).toBe(50);
    const big: any = {}; for (let i = 0; i < 150; i++) big[`k${i}`] = i;
    expect(Object.keys(ctx(big) as object).length).toBe(100);
  });
  it('keeps primitives, scrubs strings, stringifies the rest', () => {
    expect(ctx(5)).toBe(5); expect(ctx(true)).toBe(true); expect(ctx(null)).toBeNull();
    expect(ctx('Bearer abc.def')).toBe('Bearer [redacted]');
    expect(ctx(undefined)).toBe('undefined');
    expect(ctx(BigInt(10))).toBe('10');
    expect(ctx(Symbol('s'))).toBe('Symbol(s)');
    expect(ctx('x'.repeat(3000)) as string).toHaveLength(2000);
  });
});

describe('sanitizeDiagnosticText', () => {
  it('passes undefined through', () => expect(txt(undefined, 10)).toBeUndefined());
  it('redacts bearer tokens and query secrets, then truncates', () => {
    expect(txt('Authorization: Bearer abc123==', 100)).toBe('Authorization: Bearer [redacted]');
    expect(txt('/p?token=abc&x=1&password=pw', 100)).toBe('/p?token=[redacted]&x=1&password=[redacted]');
    expect(txt('abcdefghij', 4)).toBe('abcd');
  });
});

describe('sanitizeClientUrl', () => {
  it('returns falsy values untouched', () => { expect(url(undefined)).toBeUndefined(); expect(url('')).toBe(''); });
  it('strips credentials, query and hash from absolute URLs', () => {
    expect(url('https://u:p@site.com/a/b?token=1#frag')).toBe('https://site.com/a/b');
  });
  it('strips query/hash from relative URLs', () => {
    expect(url('/cart?token=1')).toBe('/cart');
    expect(url('/x#y')).toBe('/x');
  });
  it('caps length', () => {
    expect(url('/' + 'a'.repeat(3000))!.length).toBe(2000);
    expect(url('https://a.com/' + 'a'.repeat(3000))!.length).toBe(2000);
  });
});

describe('clientError handler', () => {
  beforeEach(() => { jest.clearAllMocks(); });
  it('logs a sanitised client error and answers 202', async () => {
    parse.mockReturnValue({ body: { message: 'boom Bearer tok', name: 'TypeError', stack: 'at x?token=1', context: { password: 'p', a: 1 }, url: 'https://s.com/p?secret=1', userAgent: 'UA', timestamp: 't', service: 'svc' } });
    const res = mkRes(); const next = jest.fn();
    await C.clientError({ body: {} } as any, res, next);
    const [msg, meta] = (logger.error as jest.Mock).mock.calls[0];
    expect(msg).toBe('client_error');
    expect(meta.err).toBeInstanceOf(Error);
    expect(meta.err.message).toBe('boom Bearer [redacted]');
    expect(meta.err.name).toBe('TypeError');
    expect(meta.err.stack).toBe('at x?token=[redacted]');
    expect(meta.clientContext).toEqual({ password: '[redacted]', a: 1 });
    expect(meta).toMatchObject({ clientUrl: 'https://s.com/p', clientUserAgent: 'UA', clientTimestamp: 't', service: 'svc', ip: '1.2.3.4' });
    expect(typeof meta.receivedAt).toBe('string');
    expect(res.status).toHaveBeenCalledWith(202);
    expect(next).not.toHaveBeenCalled();
  });
  it('uses defaults when optional fields are absent', async () => {
    parse.mockReturnValue({ body: { message: 'm' } });
    const res = mkRes();
    await C.clientError({ body: {} } as any, res, jest.fn());
    const meta = (logger.error as jest.Mock).mock.calls[0][1];
    expect(meta.clientContext).toBeUndefined();
    expect(meta.service).toBe('marketplace-frontend');
    expect(meta.err.name).toBe('Error');
  });
  it('forwards validation failures and logs nothing', async () => {
    const e = new Error('bad'); parse.mockImplementation(() => { throw e; });
    const next = jest.fn(); const res = mkRes();
    await C.clientError({ body: {} } as any, res, next);
    expect(next).toHaveBeenCalledWith(e);
    expect(logger.error).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
