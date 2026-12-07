jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/config/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }));
jest.mock('../../src/shared/email/emailService', () => ({
  emailService: { sendSecurityAlertEmail: jest.fn() },
}));
jest.mock('../../src/config/env', () => ({
  env: {
    jwt: {
      secret: 'access-secret-1234567890',
      refreshSecret: 'refresh-secret-1234567890',
      expiresIn: '15m',
      refreshExpiresIn: '7d',
      expiresInSeconds: 900,
    },
    securityAlert: { webhookUrl: undefined as string | undefined },
  },
}));

import jwt from 'jsonwebtoken';
import { labelFromUserAgent, labelForNativePlatform, deviceFingerprint } from '../../src/shared/auth/deviceLabel';
import {
  signAccessToken, signRefreshToken, signTokenPair, rotateTokenPair,
  verifyAccessToken, verifyRefreshToken, getTokenRemainingTTL,
} from '../../src/shared/auth/jwt';
import { sendSecurityAlert } from '../../src/shared/auth/securityAlert';
import { comparePasswordOrDummy, hashPassword, comparePassword } from '../../src/shared/auth/hash';
import { prisma } from '../../src/config/prisma';
import { emailService } from '../../src/shared/email/emailService';
import { env } from '../../src/config/env';
import { logger } from '../../src/shared/observability/logger';

describe('deviceLabel', () => {
  const UA = {
    edge: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120',
    edgeAndroid: 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36 EdgA/120',
    edgeIos: 'Mozilla/5.0 (iPhone) EdgiOS/120 Safari',
    opera: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 OPR/105',
    samsung: 'Mozilla/5.0 (Linux; Android 13) SamsungBrowser/23 Chrome/115 Mobile Safari',
    firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
    fxios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) FxiOS/120',
    chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit Chrome/120 Safari/537',
    crios: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) CriOS/120 Mobile Safari',
    safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit Version/17 Safari/605',
    chromeOs: 'Mozilla/5.0 (X11; CrOS x86_64 14541) Chrome/120 Safari/537',
    chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Safari/537',
    unknown: 'curl/8.0',
    unknownLinux: 'SomeBot (Linux)',
  };
  it.each([
    [UA.edge, 'Edge · Windows'],
    [UA.edgeAndroid, 'Edge · Android'],
    [UA.edgeIos, 'Edge · iOS'],
    [UA.opera, 'Opera · Windows'],
    ['Opera Mini (Android)', 'Opera · Android'],
    [UA.samsung, 'Samsung Internet · Android'],
    [UA.firefox, 'Firefox · Linux'],
    [UA.fxios, 'Firefox · iOS'],
    [UA.chromeMac, 'Chrome · macOS'],
    [UA.crios, 'Chrome · iOS'],
    [UA.safariMac, 'Safari · macOS'],
    [UA.chromeOs, 'Chrome · ChromeOS'],
    [UA.chromeLinux, 'Chrome · Linux'],
    [UA.unknown, 'متصفح'],
    [UA.unknownLinux, 'متصفح · Linux'],
  ])('%s -> %s', (ua, expected) => {
    expect(labelFromUserAgent(ua)).toBe(expected);
  });
  it.each([[undefined], [null], [''], [123 as any], [{} as any]])('null for %p', v => {
    expect(labelFromUserAgent(v as any)).toBeNull();
  });
  it('only reads the first 512 chars', () => {
    expect(labelFromUserAgent('x'.repeat(600) + ' Firefox Android')).toBe('متصفح');
  });
  it('clamps to 60 chars', () => {
    expect(labelFromUserAgent('Windows')!.length).toBeLessThanOrEqual(60);
  });
  it.each([
    ['ios', 'تطبيق iOS'],
    ['android', 'تطبيق Android'],
    ['web', 'تطبيق الجوال'],
    ['', 'تطبيق الجوال'],
    ['IOS', 'تطبيق الجوال'],
  ])('native %p', (p, l) => expect(labelForNativePlatform(p)).toBe(l));
  it('fingerprint is a stable 16-hex digest', () => {
    const a = deviceFingerprint('endpoint-1');
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(deviceFingerprint('endpoint-1')).toBe(a);
    expect(deviceFingerprint('endpoint-2')).not.toBe(a);
    expect(a).not.toContain('endpoint');
  });
});

describe('jwt', () => {
  it('access token round-trips and carries issuer, audience, jti', () => {
    const t = signAccessToken('u1', 's1');
    const p: any = verifyAccessToken(t);
    expect(p).toMatchObject({ userId: 'u1', sessionId: 's1', iss: 'classifieds-platform', aud: 'classifieds-platform-client' });
    expect(p.jti).toMatch(/^[0-9a-f]{32}$/);
  });
  it('every token gets a unique jti', () => {
    const a: any = jwt.decode(signAccessToken('u', 's'));
    const b: any = jwt.decode(signAccessToken('u', 's'));
    expect(a.jti).not.toBe(b.jti);
  });
  it('access and refresh secrets are not interchangeable', () => {
    expect(() => verifyRefreshToken(signAccessToken('u', 's'))).toThrow();
    expect(() => verifyAccessToken(signRefreshToken('u', 's'))).toThrow();
  });
  it('refresh token round-trips', () => {
    expect(verifyRefreshToken(signRefreshToken('u', 's'))).toMatchObject({ userId: 'u', sessionId: 's' });
  });
  it('rejects wrong issuer / audience / algorithm / alg none / tamper / garbage', () => {
    const s = 'access-secret-1234567890';
    expect(() => verifyAccessToken(jwt.sign({ userId: 'u' }, s, { issuer: 'x', audience: 'classifieds-platform-client' }))).toThrow();
    expect(() => verifyAccessToken(jwt.sign({ userId: 'u' }, s, { issuer: 'classifieds-platform', audience: 'x' }))).toThrow();
    expect(() => verifyAccessToken(jwt.sign({ userId: 'u' }, s, { algorithm: 'HS512', issuer: 'classifieds-platform', audience: 'classifieds-platform-client' }))).toThrow();
    const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from('{"userId":"u"}').toString('base64url') + '.';
    expect(() => verifyAccessToken(none)).toThrow();
    const good = signAccessToken('u', 's');
    expect(() => verifyAccessToken(good.slice(0, -2) + 'xx')).toThrow();
    expect(() => verifyAccessToken('garbage')).toThrow();
    expect(() => verifyAccessToken('')).toThrow();
  });
  it('rejects expired token', () => {
    const t = jwt.sign({ userId: 'u' }, 'access-secret-1234567890', { expiresIn: -10, issuer: 'classifieds-platform', audience: 'classifieds-platform-client' });
    expect(() => verifyAccessToken(t)).toThrow(/expired/);
  });
  it('signTokenPair shares one session id and reports ttl', () => {
    const pair = signTokenPair('u1');
    expect(pair.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect((verifyAccessToken(pair.accessToken) as any).sessionId).toBe(pair.sessionId);
    expect((verifyRefreshToken(pair.refreshToken) as any).sessionId).toBe(pair.sessionId);
    expect(pair.expiresIn).toBe(900);
  });
  it('signTokenPair makes distinct sessions', () => {
    expect(signTokenPair('u').sessionId).not.toBe(signTokenPair('u').sessionId);
  });
  it('rotateTokenPair keeps the session and omits sessionId', () => {
    const r: any = rotateTokenPair('u1', 'sess-9');
    expect(r.sessionId).toBeUndefined();
    expect((verifyAccessToken(r.accessToken) as any).sessionId).toBe('sess-9');
    expect((verifyRefreshToken(r.refreshToken) as any).sessionId).toBe('sess-9');
    expect(r.expiresIn).toBe(900);
  });
  describe('getTokenRemainingTTL', () => {
    it('approximates remaining seconds', () => {
      const ttl = getTokenRemainingTTL(signAccessToken('u', 's'));
      expect(ttl).toBeGreaterThan(890);
      expect(ttl).toBeLessThanOrEqual(900);
    });
    it('0 for expired', () => {
      expect(getTokenRemainingTTL(jwt.sign({ a: 1 }, 'k', { expiresIn: -50 }))).toBe(0);
    });
    it('0 when no exp', () => {
      expect(getTokenRemainingTTL(jwt.sign({ a: 1 }, 'k'))).toBe(0);
    });
    it('0 for garbage and non-object payloads', () => {
      expect(getTokenRemainingTTL('garbage')).toBe(0);
      expect(getTokenRemainingTTL('')).toBe(0);
    });
    it('decodes without verifying the signature', () => {
      const t = jwt.sign({ a: 1 }, 'other-secret', { expiresIn: 100 });
      expect(getTokenRemainingTTL(t)).toBeGreaterThan(90);
    });
  });
});

describe('sendSecurityAlert', () => {
  const find = prisma.user.findUnique as jest.Mock;
  const mail = emailService.sendSecurityAlertEmail as jest.Mock;
  const payload = { userId: 'u1', event: 'ACCOUNT_LOCKED' as const, ip: '1.2.3.4', userAgent: 'UA', details: { attempts: 5 } };
  let fetchMock: jest.Mock;
  beforeEach(() => {
    jest.clearAllMocks();
    find.mockResolvedValue({ email: 'a@b.c' });
    mail.mockResolvedValue(undefined);
    (env.securityAlert as any).webhookUrl = undefined;
    fetchMock = jest.fn().mockResolvedValue({ ok: true });
    (global as any).fetch = fetchMock;
  });
  it('emails the owner with ip, UA and details merged', async () => {
    await sendSecurityAlert(payload);
    expect(find).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { email: true } });
    expect(mail).toHaveBeenCalledWith('a@b.c', 'ACCOUNT_LOCKED', { ip: '1.2.3.4', userAgent: 'UA', attempts: 5 });
    expect(logger.warn).toHaveBeenCalledWith('[SECURITY ALERT] ACCOUNT_LOCKED', payload);
  });
  it('works without details', async () => {
    await sendSecurityAlert({ userId: 'u1', event: 'TOKEN_REUSE' });
    expect(mail).toHaveBeenCalledWith('a@b.c', 'TOKEN_REUSE', { ip: undefined, userAgent: undefined });
  });
  it('warns and sends no mail when user not found', async () => {
    find.mockResolvedValue(null);
    await sendSecurityAlert(payload);
    expect(mail).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Security alert: user not found for email notification', { userId: 'u1' });
  });
  it('warns when user has no email', async () => {
    find.mockResolvedValue({ email: null });
    await sendSecurityAlert(payload);
    expect(mail).not.toHaveBeenCalled();
  });
  it('never throws when the lookup fails', async () => {
    find.mockRejectedValue(new Error('db'));
    await expect(sendSecurityAlert(payload)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith('Failed to send security alert email', expect.any(Object));
  });
  it('never throws when email send fails, and still posts the webhook', async () => {
    mail.mockRejectedValue(new Error('smtp'));
    (env.securityAlert as any).webhookUrl = 'https://siem.test/hook';
    await expect(sendSecurityAlert(payload)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('does not call fetch without a webhook url', async () => {
    await sendSecurityAlert(payload);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('posts JSON with timestamp and an abort signal', async () => {
    (env.securityAlert as any).webhookUrl = 'https://siem.test/hook';
    await sendSecurityAlert(payload);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://siem.test/hook');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ userId: 'u1', event: 'ACCOUNT_LOCKED', ip: '1.2.3.4' });
    expect(new Date(body.timestamp).toString()).not.toBe('Invalid Date');
  });
  it('swallows webhook delivery failure and logs it', async () => {
    (env.securityAlert as any).webhookUrl = 'https://siem.test/hook';
    fetchMock.mockRejectedValue(new Error('net'));
    await sendSecurityAlert(payload);
    await new Promise(r => setImmediate(r));
    expect(logger.error).toHaveBeenCalledWith('Failed to deliver security alert webhook', expect.any(Object));
  });
  it('aborts the webhook after 10s', async () => {
    jest.useFakeTimers();
    try {
      (env.securityAlert as any).webhookUrl = 'https://siem.test/hook';
      let signal: AbortSignal | undefined;
      fetchMock.mockImplementation((_u: string, init: any) => { signal = init.signal; return new Promise(() => {}); });
      await sendSecurityAlert(payload);
      expect(signal!.aborted).toBe(false);
      jest.advanceTimersByTime(10_001);
      expect(signal!.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('hash', () => {
  it('hashes with bcrypt format and verifies', async () => {
    const h = await hashPassword('Pa55word!');
    expect(h).toMatch(/^\$2[aby]\$11\$/);
    expect(await comparePassword('Pa55word!', h)).toBe(true);
    expect(await comparePassword('wrong', h)).toBe(false);
  }, 20000);
  it('salts: two hashes of one password differ', async () => {
    expect(await hashPassword('x')).not.toBe(await hashPassword('x'));
  }, 20000);
  it('comparePasswordOrDummy compares against a real hash', async () => {
    const h = await hashPassword('abc12345');
    expect(await comparePasswordOrDummy('abc12345', h)).toBe(true);
    expect(await comparePasswordOrDummy('nope', h)).toBe(false);
  }, 20000);
  it.each([[null], [undefined], ['']])('always false (and still spends a compare) for hash=%p', async h => {
    expect(await comparePasswordOrDummy('anything', h as any)).toBe(false);
    expect(await comparePasswordOrDummy('dummy-timing-constant-never-matches-any-real-password', h as any)).toBe(false);
  }, 20000);
});
