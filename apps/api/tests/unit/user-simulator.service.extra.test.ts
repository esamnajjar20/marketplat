const envMock: any = { userSimulator: { isConfigured: true, runnerUrl: 'https://runner.example', runnerToken: 'tok' } };
jest.mock('../../src/config/env', () => ({ env: envMock }));

import { userSimulatorService as s } from '../../src/modules/platform/user-simulator/user-simulator.service';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { ServiceUnavailableError } from '../../src/shared/errors/ServiceUnavailableError';

const fetchMock = jest.fn();
(global as any).fetch = fetchMock;
const res = (status: number, body: any, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300, status,
  text: jest.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  arrayBuffer: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
});
const okEnv = (data: any = {}) => res(200, { success: true, data });

beforeEach(() => { fetchMock.mockReset(); envMock.userSimulator.isConfigured = true; });

describe('endpoint shapes', () => {
  it.each([
    ['getStatus', [], 'GET', '/api/status', undefined],
    ['getConfig', [], 'GET', '/api/config', undefined],
    ['updateConfig', [{ a: 1 }], 'PATCH', '/api/config', { a: 1 }],
    ['getScenarios', [], 'GET', '/api/scenarios', undefined],
    ['createScenario', [{ n: 1 }], 'POST', '/api/scenarios', { n: 1 }],
    ['updateScenario', ['s 1/x', { n: 2 }], 'PUT', '/api/scenarios/s%201%2Fx', { n: 2 }],
    ['deleteScenario', ['s/1'], 'DELETE', '/api/scenarios/s%2F1', undefined],
    ['listRuns', [25], 'GET', '/api/runs?limit=25', undefined],
    ['startRun', [{ s: 1 }], 'POST', '/api/runs', { s: 1 }],
    ['getRun', ['r/1'], 'GET', '/api/runs/r%2F1', undefined],
    ['stopRun', ['r1'], 'POST', '/api/runs/r1/stop', {}],
    ['getReport', ['r1'], 'GET', '/api/runs/r1/report', undefined],
  ])('%s -> %s %s', async (fn, args, method, path, body) => {
    fetchMock.mockResolvedValue(okEnv({ ok: 1 }));
    await expect((s as any)[fn](...args)).resolves.toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://runner.example${path}`);
    expect(init.method).toBe(method);
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.headers.Accept).toBe('application/json');
    if (body === undefined) {
      expect(init.body).toBeUndefined();
      expect(init.headers['Content-Type']).toBeUndefined();
    } else {
      expect(JSON.parse(init.body)).toEqual(body);
      expect(init.headers['Content-Type']).toBe('application/json');
    }
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('callRunner errors', () => {
  it('not configured -> 503 without any network call', async () => {
    envMock.userSimulator.isConfigured = false;
    await expect(s.getStatus()).rejects.toMatchObject({ code: 'USER_SIMULATOR_NOT_CONFIGURED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('invalid JSON -> USER_SIMULATOR_BAD_RESPONSE', async () => {
    fetchMock.mockResolvedValue(res(200, '<html>'));
    const e: any = await s.getStatus().catch(x => x);
    expect(e).toBeInstanceOf(ServiceUnavailableError);
    expect(e.code).toBe('USER_SIMULATOR_BAD_RESPONSE');
  });
  it.each([[400], [404], [422], [499]])('HTTP %i -> BadRequestError with runner message and code', async status => {
    fetchMock.mockResolvedValue(res(status, { success: false, message: 'bad scenario', error: 'SCN_BAD' }));
    const e: any = await s.getStatus().catch(x => x);
    expect(e).toBeInstanceOf(BadRequestError);
    expect(e.message).toBe('bad scenario');
    expect(e.code).toBe('SCN_BAD');
  });
  it('4xx without code/message falls back to defaults', async () => {
    fetchMock.mockResolvedValue(res(403, { success: false }));
    const e: any = await s.getStatus().catch(x => x);
    expect(e).toBeInstanceOf(BadRequestError);
    expect(e.message).toBe('Simulator runner returned HTTP 403');
    expect(e.code).toBe('USER_SIMULATOR_REQUEST_REJECTED');
  });
  it.each([[500], [502], [503]])('HTTP %i -> ServiceUnavailable with runnerStatus', async status => {
    fetchMock.mockResolvedValue(res(status, { success: false, message: 'down' }));
    const e: any = await s.getStatus().catch(x => x);
    expect(e).toBeInstanceOf(ServiceUnavailableError);
    expect(e.code).toBe('USER_SIMULATOR_RUNNER_ERROR');
    expect(e.details ?? e.meta ?? e.data).toMatchObject({ runnerStatus: status });
  });
  it('5xx keeps runner error code and default message', async () => {
    fetchMock.mockResolvedValue(res(500, { success: false, error: 'BOOM' }));
    const e: any = await s.getStatus().catch(x => x);
    expect(e.code).toBe('BOOM');
    expect(e.message).toBe('Simulator runner returned HTTP 500');
  });
  it('200 with success:false is still an error', async () => {
    fetchMock.mockResolvedValue(res(200, { success: false, message: 'nope' }));
    await expect(s.getStatus()).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
  it('non-string message is ignored', async () => {
    fetchMock.mockResolvedValue(res(500, { success: false, message: { x: 1 } }));
    const e: any = await s.getStatus().catch(x => x);
    expect(e.message).toBe('Simulator runner returned HTTP 500');
  });
  it('AbortError -> USER_SIMULATOR_TIMEOUT', async () => {
    const err = new Error('aborted'); err.name = 'AbortError';
    fetchMock.mockRejectedValue(err);
    await expect(s.getStatus()).rejects.toMatchObject({ code: 'USER_SIMULATOR_TIMEOUT' });
  });
  it.each([[new Error('ECONNREFUSED')], ['str']])('network failure %p -> UNREACHABLE', async err => {
    fetchMock.mockRejectedValue(err);
    await expect(s.getStatus()).rejects.toMatchObject({ code: 'USER_SIMULATOR_UNREACHABLE' });
  });
  it('aborts the fetch after 12s', async () => {
    jest.useFakeTimers();
    try {
      let signal!: AbortSignal;
      fetchMock.mockImplementation((_u: string, init: any) => { signal = init.signal; return new Promise(() => {}); });
      void s.getStatus().catch(() => undefined);
      await Promise.resolve();
      jest.advanceTimersByTime(11_999);
      expect(signal.aborted).toBe(false);
      jest.advanceTimersByTime(2);
      expect(signal.aborted).toBe(true);
    } finally { jest.useRealTimers(); }
  });
  it('clears its timer on success (no pending timers)', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(okEnv());
      await s.getStatus();
      expect(jest.getTimerCount()).toBe(0);
    } finally { jest.useRealTimers(); }
  });
});

describe('getArtifact', () => {
  const rid = 'run-12345678';
  const png = (over: any = {}) => res(200, '', { 'content-type': 'image/png', ...over });

  it.each([
    ['short', 'a.png'], ['x'.repeat(81), 'a.png'], ['run 12345678', 'a.png'], ['run/12345678', 'a.png'],
    [rid, 'a.jpg'], [rid, '../a.png'], [rid, 'a..b.png'], [rid, '.png'], [rid, 'a/b.png'], [rid, 'a'.repeat(181) + '.png'], [rid, ''],
  ])('rejects ref run=%s name=%s', async (r, n) => {
    await expect(s.getArtifact(r, n)).rejects.toMatchObject({ code: 'USER_SIMULATOR_INVALID_ARTIFACT' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('accepts upper-case .PNG', async () => {
    fetchMock.mockResolvedValue(png());
    await expect(s.getArtifact(rid, 'Shot_1.PNG')).resolves.toMatchObject({ contentType: 'image/png' });
  });
  it('not configured -> 503 (after ref validation)', async () => {
    envMock.userSimulator.isConfigured = false;
    await expect(s.getArtifact(rid, 'a.png')).rejects.toMatchObject({ code: 'USER_SIMULATOR_NOT_CONFIGURED' });
    await expect(s.getArtifact('x', 'a.png')).rejects.toMatchObject({ code: 'USER_SIMULATOR_INVALID_ARTIFACT' });
  });
  it('fetches the encoded url with bearer auth only', async () => {
    fetchMock.mockResolvedValue(png());
    const r = await s.getArtifact(rid, 'a b.png').catch(e => e);
    // a space is not an allowed name character
    expect(r).toBeInstanceOf(BadRequestError);
    await s.getArtifact(rid, 'a-b_1.png');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://runner.example/api/runs/${rid}/artifacts/a-b_1.png`);
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' });
  });
  it('returns the buffer', async () => {
    fetchMock.mockResolvedValue(png());
    const r = await s.getArtifact(rid, 'a.png');
    expect(Buffer.isBuffer(r.data)).toBe(true);
    expect([...r.data]).toEqual([1, 2, 3]);
  });
  it('content-type with parameters and case is normalised', async () => {
    fetchMock.mockResolvedValue(png({ 'content-type': 'IMAGE/PNG; charset=binary' }));
    await expect(s.getArtifact(rid, 'a.png')).resolves.toMatchObject({ contentType: 'image/png' });
  });
  it.each([['image/jpeg'], ['text/html'], [undefined]])('rejects content-type %p', async ct => {
    fetchMock.mockResolvedValue(res(200, '', ct ? { 'content-type': ct } : {}));
    await expect(s.getArtifact(rid, 'a.png')).rejects.toMatchObject({ code: 'USER_SIMULATOR_BAD_ARTIFACT_TYPE' });
  });
  it('rejects artifacts over 15MB', async () => {
    const r = png();
    r.arrayBuffer.mockResolvedValue(new ArrayBuffer(15 * 1024 * 1024 + 1));
    fetchMock.mockResolvedValue(r);
    await expect(s.getArtifact(rid, 'a.png')).rejects.toBeInstanceOf(BadRequestError);
  });
  it('accepts exactly 15MB', async () => {
    const r = png();
    r.arrayBuffer.mockResolvedValue(new ArrayBuffer(15 * 1024 * 1024));
    fetchMock.mockResolvedValue(r);
    await expect(s.getArtifact(rid, 'a.png')).resolves.toBeDefined();
  });
  it.each([[404], [400], [499]])('HTTP %i -> ARTIFACT_NOT_FOUND bad request using the runner message', async status => {
    fetchMock.mockResolvedValue(res(status, { message: 'no such shot' }));
    const e: any = await s.getArtifact(rid, 'a.png').catch(x => x);
    expect(e).toBeInstanceOf(BadRequestError);
    expect(e.code).toBe('USER_SIMULATOR_ARTIFACT_NOT_FOUND');
    expect(e.message).toBe('no such shot');
  });
  it('4xx with unparsable body uses the default message', async () => {
    fetchMock.mockResolvedValue(res(404, 'not json'));
    const e: any = await s.getArtifact(rid, 'a.png').catch(x => x);
    expect(e.message).toBe('Simulator artifact request returned HTTP 404');
  });
  it('4xx with non-string message uses the default message', async () => {
    fetchMock.mockResolvedValue(res(404, { message: 5 }));
    const e: any = await s.getArtifact(rid, 'a.png').catch(x => x);
    expect(e.message).toBe('Simulator artifact request returned HTTP 404');
  });
  it('5xx -> ARTIFACT_ERROR', async () => {
    fetchMock.mockResolvedValue(res(502, { message: 'bad gateway' }));
    const e: any = await s.getArtifact(rid, 'a.png').catch(x => x);
    expect(e).toBeInstanceOf(ServiceUnavailableError);
    expect(e.code).toBe('USER_SIMULATOR_ARTIFACT_ERROR');
  });
  it('AbortError -> TIMEOUT, other -> UNREACHABLE', async () => {
    const err = new Error('a'); err.name = 'AbortError';
    fetchMock.mockRejectedValueOnce(err);
    await expect(s.getArtifact(rid, 'a.png')).rejects.toMatchObject({ code: 'USER_SIMULATOR_TIMEOUT' });
    fetchMock.mockRejectedValueOnce(new Error('x'));
    await expect(s.getArtifact(rid, 'a.png')).rejects.toMatchObject({ code: 'USER_SIMULATOR_UNREACHABLE' });
  });
  it('aborts after 15s', async () => {
    jest.useFakeTimers();
    try {
      let signal!: AbortSignal;
      fetchMock.mockImplementation((_u: string, init: any) => { signal = init.signal; return new Promise(() => {}); });
      void s.getArtifact(rid, 'a.png').catch(() => undefined);
      await Promise.resolve();
      jest.advanceTimersByTime(14_999);
      expect(signal.aborted).toBe(false);
      jest.advanceTimersByTime(2);
      expect(signal.aborted).toBe(true);
    } finally { jest.useRealTimers(); }
  });
});
