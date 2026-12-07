import express, { Express, Request, RequestHandler, Response } from 'express';
import request from 'supertest';
import {
  uploadMiddleware,
  uploadAudioMiddleware,
  uploadMessageFileMiddleware,
} from '../../src/middlewares/upload.middleware';
import { errorMiddleware } from '../../src/middlewares/error.middleware';
import { acquireMediaUploadLease } from '../../src/shared/locks/distributedSemaphore';
import { logger } from '../../src/shared/observability/logger';
import { validJpegBuffer } from '../helpers/fileSignature.helper';

jest.mock('../../src/shared/locks/distributedSemaphore', () => ({
  MEDIA_UPLOAD_GLOBAL_CONCURRENCY: 3,
  acquireMediaUploadLease: jest.fn(),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const acquire = acquireMediaUploadLease as jest.Mock;
let released: jest.Mock;
const okLease = () => { released = jest.fn().mockResolvedValue(undefined); return { release: released, extend: jest.fn() }; };

const app = (mw: RequestHandler): Express => {
  const a = express();
  a.post('/u', mw, (req: Request, res: Response) => res.status(200).json({ ok: true, file: req.file?.originalname ?? null }));
  a.use(errorMiddleware);
  return a;
};
const settle = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => { jest.clearAllMocks(); acquire.mockImplementation(async () => okLease()); });

describe('uploadAudioMiddleware', () => {
  const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(16)]);
  const send = (buf: Buffer, mime: string, field = 'audio') =>
    request(app(uploadAudioMiddleware)).post('/u').attach(field, buf, { filename: 'v.bin', contentType: mime });

  it('accepts a real ogg voice note and releases the lease afterwards', async () => {
    const res = await send(OGG, 'audio/ogg');
    expect(res.status).toBe(200);
    await settle();
    expect(released).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['audio/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])],
    ['audio/mp4', Buffer.concat([Buffer.alloc(4), Buffer.from('ftypmp42')])],
    ['audio/mpeg', Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000')],
    ['audio/wav', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])],
  ])('accepts a valid %s', async (mime, buf) => {
    expect((await send(buf, mime)).status).toBe(200);
  });
  it('rejects bytes that do not match the declared audio type', async () => {
    const res = await send(Buffer.from('not audio at all'), 'audio/ogg');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects unsupported audio MIME types before buffering', async () => {
    const res = await send(OGG, 'audio/x-weird');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects a missing file', async () => {
    const res = await request(app(uploadAudioMiddleware)).post('/u').field('x', 'y');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects an unexpected field name via multer', async () => {
    const res = await send(OGG, 'audio/ogg', 'other');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUDIO_TYPE');
  });
  it('rejects oversized files by Content-Length without touching the semaphore', async () => {
    const res = await request(app(uploadAudioMiddleware)).post('/u').set('Content-Length', String(9 * 1024 * 1024))
      .set('Content-Type', 'multipart/form-data; boundary=x').send('x');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FILE_TOO_LARGE');
    expect(acquire).not.toHaveBeenCalled();
  });
  it('rejects a file over 8MB streamed through multer', async () => {
    const res = await send(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(8 * 1024 * 1024)]), 'audio/ogg');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FILE_TOO_LARGE');
  });
});

describe('uploadMessageFileMiddleware', () => {
  const send = (buf: Buffer, mime: string, name = 'f.bin') =>
    request(app(uploadMessageFileMiddleware)).post('/u').attach('file', buf, { filename: name, contentType: mime });

  it('accepts pdf, text, json and zip with matching bytes', async () => {
    expect((await send(Buffer.from('%PDF-1.4 x'), 'application/pdf', 'a.pdf')).body.file).toBe('a.pdf');
    expect((await send(Buffer.from('hello'), 'text/plain')).status).toBe(200);
    expect((await send(Buffer.from('{"a":1}'), 'application/json')).status).toBe(200);
    expect((await send(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]), 'application/zip')).status).toBe(200);
  });
  it('rejects content that contradicts the declared type', async () => {
    for (const [buf, mime] of [[Buffer.from('plain'), 'application/pdf'], [Buffer.from('{bad'), 'application/json'], [Buffer.from('MZ\u0000\u0000'), 'text/plain']] as const) {
      const res = await send(buf as Buffer, mime);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_FILE_TYPE');
    }
  });
  it('rejects unsupported MIME types', async () => {
    const res = await send(Buffer.from('x'), 'application/x-msdownload');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });
  it('rejects a missing file and an unexpected field', async () => {
    expect((await request(app(uploadMessageFileMiddleware)).post('/u').field('a', 'b')).body.code).toBe('INVALID_FILE_TYPE');
    const res = await request(app(uploadMessageFileMiddleware)).post('/u').attach('wrong', Buffer.from('x'), { filename: 'a.txt', contentType: 'text/plain' });
    expect(res.status).toBe(400);
  });
  it('rejects oversized Content-Length early and files over 15MB in multer', async () => {
    const r1 = await request(app(uploadMessageFileMiddleware)).post('/u').set('Content-Length', String(16 * 1024 * 1024))
      .set('Content-Type', 'multipart/form-data; boundary=x').send('x');
    expect(r1.body.code).toBe('FILE_TOO_LARGE');
    expect(acquire).not.toHaveBeenCalled();
    const r2 = await send(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(15 * 1024 * 1024 + 10)]), 'application/pdf');
    expect(r2.status).toBe(400);
    expect(r2.body.code).toBe('FILE_TOO_LARGE');
  });
});

describe('distributed lease handling', () => {
  const mw = uploadAudioMiddleware;
  const send = () => request(app(mw)).post('/u').attach('audio', Buffer.concat([Buffer.from('OggS'), Buffer.alloc(8)]), { filename: 'v.ogg', contentType: 'audio/ogg' });

  it('capacity full -> 503 MEDIA_UPLOAD_CAPACITY', async () => {
    acquire.mockResolvedValue(null);
    const res = await send();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('MEDIA_UPLOAD_CAPACITY');
  });
  it('semaphore error -> 503 MEDIA_UPLOAD_COORDINATION_UNAVAILABLE and it is logged', async () => {
    acquire.mockRejectedValue(new Error('redis down'));
    const res = await send();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('MEDIA_UPLOAD_COORDINATION_UNAVAILABLE');
    expect(logger.error).toHaveBeenCalledWith('Distributed media upload semaphore unavailable', { error: 'redis down' });
  });
  it('non-Error semaphore failures are logged generically', async () => {
    acquire.mockRejectedValue('x');
    await send();
    expect(logger.error).toHaveBeenCalledWith('Distributed media upload semaphore unavailable', { error: 'unknown Redis error' });
  });
  it('a failing lease release is logged and does not break the response', async () => {
    acquire.mockImplementation(async () => { const l = okLease(); released.mockRejectedValue(new Error('release failed')); return l; });
    const res = await send();
    expect(res.status).toBe(200);
    await settle();
    expect(logger.error).toHaveBeenCalledWith('Failed to release distributed media upload lease', { error: 'release failed' });
  });
  it('non-Error release failures use the generic message', async () => {
    acquire.mockImplementation(async () => { const l = okLease(); released.mockRejectedValue('x'); return l; });
    await send();
    await settle();
    expect(logger.error).toHaveBeenCalledWith('Failed to release distributed media upload lease', { error: 'unknown Redis error' });
  });
  it('a lease that arrives after the client left is released immediately and the handler never runs', async () => {
    const handler = jest.fn();
    let finishAcquire!: (l: any) => void;
    acquire.mockImplementation(() => new Promise(r => { finishAcquire = r; }));
    const req: any = { headers: {} };
    const listeners: Record<string, () => void> = {};
    const res: any = { once: (e: string, f: () => void) => { listeners[e] = f; }, off: jest.fn(), destroyed: true, writableEnded: false };
    const next = jest.fn();
    uploadMiddleware(req, res, next);
    await settle();
    const lease = okLease();
    finishAcquire(lease);
    await settle();
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
  it('late lease release failure is logged', async () => {
    let finishAcquire!: (l: any) => void;
    acquire.mockImplementation(() => new Promise(r => { finishAcquire = r; }));
    const res: any = { once: jest.fn(), off: jest.fn(), destroyed: true, writableEnded: false };
    uploadMiddleware({ headers: {} } as any, res, jest.fn());
    await settle();
    finishAcquire({ release: jest.fn().mockRejectedValue(new Error('late')) });
    await settle();
    expect(logger.error).toHaveBeenCalledWith('Failed to release late distributed media upload lease', { error: 'late' });
  });
});

describe('uploadMiddleware (single image) error mapping', () => {
  const single = () => app(uploadMiddleware);
  it('unexpected field name -> UNEXPECTED_FILE_FIELD', async () => {
    const res = await request(single()).post('/u').attach('avatar', validJpegBuffer(), { filename: 'a.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNEXPECTED_FILE_FIELD');
  });
  it('too many text fields -> TOO_MANY_FORM_FIELDS', async () => {
    let r = request(single()).post('/u');
    for (let i = 0; i < 25; i++) r = r.field(`f${i}`, 'v');
    const res = await r.attach('image', validJpegBuffer(), { filename: 'a.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOO_MANY_FORM_FIELDS');
  });
});
