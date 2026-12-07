/** Coverage batch 20: audio / message-file upload middleware + lease edge cases (real multer via supertest). */
import express, { Request, Response } from 'express';
import request from 'supertest';
import { uploadAudioMiddleware, uploadMessageFileMiddleware, uploadMiddleware, uploadMultipleMiddleware } from '../../src/middlewares/upload.middleware';
import { errorMiddleware } from '../../src/middlewares/error.middleware';
import { validJpegBuffer } from '../helpers/fileSignature.helper';

const sem: { acquire: jest.Mock } = { acquire: jest.fn() };
jest.mock('../../src/shared/locks/distributedSemaphore', () => ({
  MEDIA_UPLOAD_GLOBAL_CONCURRENCY: 3,
  acquireMediaUploadLease: (...a: any[]) => sem.acquire(...a),
}));
const sig = { audio: jest.fn(), file: jest.fn() };
jest.mock('../../src/shared/media/messageFileSignature', () => ({
  isAllowedChatAudioContent: (...a: any[]) => sig.audio(...a),
  isAllowedChatFileContent: (...a: any[]) => sig.file(...a),
}));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
import { logger } from '../../src/shared/observability/logger';

const release = jest.fn();
const okLease = () => ({ release, extend: async () => true });

const appFor = (mw: any) => {
  const app = express();
  app.post('/u', mw, (req: Request, res: Response) => res.status(200).json({ ok: true, name: req.file?.originalname ?? null, mime: req.file?.mimetype ?? null }));
  app.use(errorMiddleware);
  return app;
};

beforeEach(() => {
  jest.clearAllMocks();
  release.mockReset().mockResolvedValue(undefined);
  sem.acquire.mockReset().mockImplementation(async () => okLease());
  sig.audio.mockReset().mockReturnValue(true);
  sig.file.mockReset().mockReturnValue(true);
});

describe('uploadAudioMiddleware', () => {
  const send = (over: { type?: string; field?: string; size?: number; headers?: Record<string, string> } = {}) => {
    const r = request(appFor(uploadAudioMiddleware)).post('/u');
    for (const [k, v] of Object.entries(over.headers ?? {})) r.set(k, v);
    return r.attach(over.field ?? 'audio', Buffer.alloc(over.size ?? 64, 1), { filename: 'v.webm', contentType: over.type ?? 'audio/webm' });
  };
  it('accepts a valid recording and releases the lease', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, name: 'v.webm', mime: 'audio/webm' });
    expect(sig.audio).toHaveBeenCalledWith(expect.any(Buffer), 'audio/webm');
    await new Promise(r => setImmediate(r));
    expect(release).toHaveBeenCalledTimes(1);
  });
  it.each(['audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'])('accepts %s', async type => {
    expect((await send({ type })).status).toBe(200);
  });
  it('rejects unsupported mime types with INVALID_AUDIO_TYPE', async () => {
    const res = await send({ type: 'video/mp4' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects content that fails the signature check', async () => {
    sig.audio.mockReturnValue(false);
    const res = await send();
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects a multipart without the audio field (no file -> content check fails)', async () => {
    const res = await request(appFor(uploadAudioMiddleware)).post('/u').field('note', 'x');
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects an unexpected file field via MulterError', async () => {
    const res = await send({ field: 'wrong' });
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects files over 8MB with FILE_TOO_LARGE', async () => {
    const res = await send({ size: 8 * 1024 * 1024 + 10 });
    expect(res.status).toBe(400); expect(res.body.code).toBe('FILE_TOO_LARGE');
  });
  it('503 MEDIA_UPLOAD_CAPACITY when no lease is available', async () => {
    sem.acquire.mockResolvedValue(null);
    const res = await send();
    expect(res.status).toBe(503); expect(res.body.code).toBe('MEDIA_UPLOAD_CAPACITY');
  });
  it('503 coordination-unavailable when the semaphore throws (and logs)', async () => {
    sem.acquire.mockRejectedValue(new Error('redis down'));
    const res = await send();
    expect(res.status).toBe(503); expect(res.body.code).toBe('MEDIA_UPLOAD_COORDINATION_UNAVAILABLE');
    expect(logger.error).toHaveBeenCalledWith('Distributed media upload semaphore unavailable', { error: 'redis down' });
  });
  it('non-Error semaphore failure logs "unknown Redis error"', async () => {
    sem.acquire.mockRejectedValue('weird');
    await send();
    expect(logger.error).toHaveBeenCalledWith('Distributed media upload semaphore unavailable', { error: 'unknown Redis error' });
  });
  it('logs (but survives) a lease release failure', async () => {
    release.mockRejectedValue(new Error('release failed'));
    const res = await send();
    expect(res.status).toBe(200);
    await new Promise(r => setTimeout(r, 20));
    expect(logger.error).toHaveBeenCalledWith('Failed to release distributed media upload lease', { error: 'release failed' });
  });
  it('logs "unknown Redis error" for a non-Error release failure', async () => {
    release.mockRejectedValue('nope');
    await send();
    await new Promise(r => setTimeout(r, 20));
    expect(logger.error).toHaveBeenCalledWith('Failed to release distributed media upload lease', { error: 'unknown Redis error' });
  });
});

describe('uploadMessageFileMiddleware', () => {
  const send = (over: { type?: string; field?: string; size?: number; name?: string } = {}) =>
    request(appFor(uploadMessageFileMiddleware)).post('/u').attach(over.field ?? 'file', Buffer.alloc(over.size ?? 64, 1), { filename: over.name ?? 'r.pdf', contentType: over.type ?? 'application/pdf' });
  it('accepts a valid document', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'r.pdf', mime: 'application/pdf' });
    expect(sig.file).toHaveBeenCalledWith(expect.any(Buffer), 'application/pdf');
  });
  it.each(['text/plain', 'text/csv', 'application/json', 'application/zip', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])('accepts %s', async type => {
    expect((await send({ type })).status).toBe(200);
  });
  it.each(['application/x-msdownload', 'image/png', 'text/html', 'application/octet-stream'])('rejects %s with INVALID_FILE_TYPE', async type => {
    const res = await send({ type });
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });
  it('rejects content that does not match its declared type', async () => {
    sig.file.mockReturnValue(false);
    const res = await send();
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });
  it('rejects a request with no file', async () => {
    const res = await request(appFor(uploadMessageFileMiddleware)).post('/u').field('a', 'b');
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });
  it('maps other multer errors (unexpected field) to INVALID_FILE_TYPE', async () => {
    const res = await send({ field: 'nope' });
    expect(res.status).toBe(400); expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });
  it('rejects files over 15MB with FILE_TOO_LARGE', async () => {
    const res = await send({ size: 15 * 1024 * 1024 + 10 });
    expect(res.status).toBe(400); expect(res.body.code).toBe('FILE_TOO_LARGE');
  });
  it('503 when at capacity', async () => {
    sem.acquire.mockResolvedValue(null);
    const res = await send();
    expect(res.status).toBe(503); expect(res.body.code).toBe('MEDIA_UPLOAD_CAPACITY');
  });
});

describe('content-length guards (direct)', () => {
  const run = (mw: any, headers: Record<string, string>) => new Promise<unknown>(resolve => {
    const req: any = { headers, is: () => true };
    mw(req, { once: jest.fn(), off: jest.fn() }, (e?: unknown) => resolve(e));
  });
  it('audio: >8MB+64KB content-length -> FILE_TOO_LARGE without acquiring a lease', async () => {
    const e: any = await run(uploadAudioMiddleware, { 'content-length': String(8 * 1024 * 1024 + 64 * 1024 + 1) });
    expect(e.code).toBe('FILE_TOO_LARGE'); expect(sem.acquire).not.toHaveBeenCalled();
  });
  it('message file: >15MB+64KB content-length -> FILE_TOO_LARGE without a lease', async () => {
    const e: any = await run(uploadMessageFileMiddleware, { 'content-length': String(15 * 1024 * 1024 + 64 * 1024 + 1) });
    expect(e.code).toBe('FILE_TOO_LARGE'); expect(sem.acquire).not.toHaveBeenCalled();
  });
  it.each([['single', uploadMiddleware], ['multi', uploadMultipleMiddleware]] as const)('%s image: oversized content-length -> REQUEST_TOO_LARGE', async (_n, mw) => {
    const e: any = await run(mw, { 'content-length': String(10 * 1024 * 1024 * 1024) });
    expect(e.code).toBe('REQUEST_TOO_LARGE'); expect(sem.acquire).not.toHaveBeenCalled();
  });
});

describe('lease edge cases', () => {
  it('a lease granted after the response already closed is released immediately and never runs multer', async () => {
    let grant!: (l: unknown) => void;
    sem.acquire.mockImplementation(() => new Promise(r => { grant = r; }));
    const res: any = new (require('events').EventEmitter)();
    res.off = res.removeListener; res.destroyed = false; res.writableEnded = false;
    const next = jest.fn();
    const req: any = { headers: {}, is: () => true };
    uploadAudioMiddleware(req, res, next);
    res.emit('close');
    grant(okLease());
    await new Promise(r => setTimeout(r, 10));
    expect(release).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });
  it('a late lease release failure is logged', async () => {
    let grant!: (l: unknown) => void;
    sem.acquire.mockImplementation(() => new Promise(r => { grant = r; }));
    release.mockRejectedValue(new Error('late fail'));
    const res: any = new (require('events').EventEmitter)();
    res.off = res.removeListener; res.destroyed = true; res.writableEnded = false;
    uploadAudioMiddleware({ headers: {}, is: () => true } as any, res, jest.fn());
    grant(okLease());
    await new Promise(r => setTimeout(r, 10));
    expect(logger.error).toHaveBeenCalledWith('Failed to release late distributed media upload lease', { error: 'late fail' });
  });
  it('late release failure with a non-Error is logged as unknown', async () => {
    let grant!: (l: unknown) => void;
    sem.acquire.mockImplementation(() => new Promise(r => { grant = r; }));
    release.mockRejectedValue(42);
    const res: any = new (require('events').EventEmitter)();
    res.off = res.removeListener; res.destroyed = false; res.writableEnded = true;
    uploadAudioMiddleware({ headers: {}, is: () => true } as any, res, jest.fn());
    grant(okLease());
    await new Promise(r => setTimeout(r, 10));
    expect(logger.error).toHaveBeenCalledWith('Failed to release late distributed media upload lease', { error: 'unknown Redis error' });
  });
  it('image single upload: valid jpeg passes through and releases', async () => {
    const res = await request(appFor(uploadMiddleware)).post('/u').attach('image', validJpegBuffer(), { filename: 'p.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(200);
    await new Promise(r => setImmediate(r));
    expect(release).toHaveBeenCalledTimes(1);
  });
});
