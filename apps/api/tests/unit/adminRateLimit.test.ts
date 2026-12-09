import type { NextFunction, Request, Response } from 'express';
import { adminRateLimit } from '../../src/middlewares/rateLimit.middleware';

function makeReq(method: string, userId: string): Request {
  return {
    method,
    ip: '203.0.113.9',
    headers: {},
    app: { get: () => undefined },
    user: { id: userId },
    requestId: 'test',
  } as unknown as Request;
}

function makeRes() {
  const headers: Record<string, string> = {};
  const res = {
    locals: {} as Record<string, unknown>,
    statusCode: 200,
    body: undefined as unknown,
    headers,
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); return res; },
    getHeader(k: string) { return headers[k.toLowerCase()]; },
    status(c: number) { res.statusCode = c; return res; },
    json(b: unknown) { res.body = b; return res; },
    append(k: string, v: string) { headers[k.toLowerCase()] = String(v); return res; },
    set(k: string, v: string) { headers[k.toLowerCase()] = String(v); return res; },
    header(k: string, v: string) { headers[k.toLowerCase()] = String(v); return res; },
  };
  return res;
}

async function hit(method: string, userId: string) {
  const req = makeReq(method, userId);
  const res = makeRes();
  let passed = false;
  await new Promise<void>((resolve) => {
    const next: NextFunction = () => { passed = true; resolve(); };
    const origJson = res.json;
    res.json = (b: unknown) => { origJson(b); resolve(); return res; };
    adminRateLimit(req, res as unknown as Response, next);
  });
  return { passed, res };
}

describe('adminRateLimit', () => {
  it('does not let admin GET browsing consume the write budget', async () => {
    for (let i = 0; i < 250; i++) {
      const r = await hit('GET', 'admin-get-user');
      expect(r.passed).toBe(true);
    }
    const w = await hit('POST', 'admin-get-user');
    expect(w.passed).toBe(true);
  });

  it('blocks the 201st write with 429 and a Retry-After header', async () => {
    let last = await hit('POST', 'admin-write-user');
    for (let i = 0; i < 200; i++) last = await hit('POST', 'admin-write-user');
    expect(last.passed).toBe(false);
    expect(last.res.statusCode).toBe(429);
    expect(Number(last.res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
