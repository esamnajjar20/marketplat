type EnvShape = any;

function load(envOverride: EnvShape) {
  let mod: typeof import('../../src/shared/auth/authCookies');
  jest.isolateModules(() => {
    jest.doMock('../../src/config/env', () => ({ env: envOverride }));
    mod = require('../../src/shared/auth/authCookies');
  });
  return mod!;
}
const mkEnv = (over: any = {}) => ({
  nodeEnv: 'test',
  jwt: { refreshExpiresInSeconds: 604800 },
  security: { cookieSameSite: 'none', cookieDomain: undefined },
  ...over,
});
const mkRes = () => ({ cookie: jest.fn(), clearCookie: jest.fn() }) as any;

afterEach(() => jest.resetModules());

describe('refresh token cookie', () => {
  it('sets httpOnly, scoped, secure cookie with matching maxAge (sameSite none)', () => {
    const m = load(mkEnv());
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie).toHaveBeenCalledWith('refreshToken', 'rt', {
      httpOnly: true, secure: true, sameSite: 'none', path: '/api/v1/auth', maxAge: 604800 * 1000,
    });
  });
  it('lax outside production is not secure', () => {
    const m = load(mkEnv({ security: { cookieSameSite: 'lax' } }));
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie.mock.calls[0][2]).toMatchObject({ sameSite: 'lax', secure: false });
  });
  it('lax in production is secure', () => {
    const m = load(mkEnv({ nodeEnv: 'production', security: { cookieSameSite: 'lax' } }));
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie.mock.calls[0][2]).toMatchObject({ secure: true });
  });
  it('strict outside production is not secure', () => {
    const m = load(mkEnv({ security: { cookieSameSite: 'strict' } }));
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie.mock.calls[0][2]).toMatchObject({ sameSite: 'strict', secure: false });
  });
  it('adds domain only when configured', () => {
    const m = load(mkEnv({ security: { cookieSameSite: 'none', cookieDomain: '.example.com' } }));
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie.mock.calls[0][2].domain).toBe('.example.com');
    const m2 = load(mkEnv());
    const res2 = mkRes();
    m2.setRefreshTokenCookie(res2, 'rt');
    expect('domain' in res2.cookie.mock.calls[0][2]).toBe(false);
  });
  it('falls back to lax when env.security is missing', () => {
    const m = load(mkEnv({ security: undefined }));
    const res = mkRes();
    m.setRefreshTokenCookie(res, 'rt');
    expect(res.cookie.mock.calls[0][2]).toMatchObject({ sameSite: 'lax', secure: false });
    expect('domain' in res.cookie.mock.calls[0][2]).toBe(false);
  });
  it('clear uses same attributes without maxAge', () => {
    const m = load(mkEnv());
    const res = mkRes();
    m.clearRefreshTokenCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('refreshToken', {
      httpOnly: true, secure: true, sameSite: 'none', path: '/api/v1/auth',
    });
  });
  it.each([
    [{ cookies: { refreshToken: 'abc' } }, 'abc'],
    [{ cookies: {} }, undefined],
    [{}, undefined],
    [{ cookies: null }, undefined],
  ])('reads from %p', (req, exp) => {
    expect(load(mkEnv()).getRefreshTokenFromCookie(req as any)).toBe(exp);
  });
});

describe('csrf cookie', () => {
  it('generates a 64-hex token, readable by JS, root path', () => {
    const m = load(mkEnv());
    const res = mkRes();
    const t = m.setCsrfCookie(res);
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(res.cookie).toHaveBeenCalledWith('csrfToken', t, {
      httpOnly: false, secure: true, sameSite: 'none', path: '/', maxAge: 604800 * 1000,
    });
  });
  it('tokens are unique', () => {
    const m = load(mkEnv());
    expect(m.setCsrfCookie(mkRes())).not.toBe(m.setCsrfCookie(mkRes()));
  });
  it('clear and name', () => {
    const m = load(mkEnv());
    const res = mkRes();
    m.clearCsrfCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('csrfToken', { httpOnly: false, secure: true, sameSite: 'none', path: '/' });
    expect(m.getCsrfCookieName()).toBe('csrfToken');
  });
});

describe('session hint cookie', () => {
  it('sets, clears and names', () => {
    const m = load(mkEnv());
    const res = mkRes();
    m.setSessionHintCookie(res);
    expect(res.cookie).toHaveBeenCalledWith('app_has_session', '1', {
      httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 604800 * 1000,
    });
    m.clearSessionHintCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('app_has_session', { httpOnly: true, secure: true, sameSite: 'none', path: '/' });
    expect(m.getSessionHintCookieName()).toBe('app_has_session');
  });
});

describe.each([['test', false], ['production', true]])('oauth cookies (%s)', (nodeEnv, secure) => {
  const m = () => load(mkEnv({ nodeEnv }));
  const base = { httpOnly: true, secure, sameSite: 'lax', path: '/api/v1/auth/google' };
  it('state: set returns 64-hex, 10 min', () => {
    const res = mkRes();
    const s = m().generateAndSetOAuthState(res);
    expect(s).toMatch(/^[0-9a-f]{64}$/);
    expect(res.cookie).toHaveBeenCalledWith('oauth_state', s, { ...base, maxAge: 600000 });
  });
  it('state: clear and read', () => {
    const mod = m();
    const res = mkRes();
    mod.clearOAuthStateCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('oauth_state', base);
    expect(mod.getOAuthStateFromCookie({ cookies: { oauth_state: 'x' } } as any)).toBe('x');
    expect(mod.getOAuthStateFromCookie({} as any)).toBeUndefined();
  });
  it('purpose: set and clear', () => {
    const mod = m();
    const res = mkRes();
    mod.setOAuthPurpose(res, 'link');
    expect(res.cookie).toHaveBeenCalledWith('oauth_purpose', 'link', { ...base, maxAge: 600000 });
    mod.clearOAuthPurpose(res);
    expect(res.clearCookie).toHaveBeenCalledWith('oauth_purpose', base);
  });
  it('mobile flow: set and clear', () => {
    const mod = m();
    const res = mkRes();
    mod.setMobileOAuthFlowCookie(res, 'f'.repeat(64));
    expect(res.cookie).toHaveBeenCalledWith('oauth_mobile_flow', 'f'.repeat(64), { ...base, maxAge: 600000 });
    mod.clearMobileOAuthFlowCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('oauth_mobile_flow', base);
  });
});

describe('getOAuthPurpose', () => {
  it.each([
    ['verify', 'verify'], ['reset', 'reset'], ['link', 'link'], ['delete', 'delete'],
    ['VERIFY', undefined], ['admin', undefined], ['', undefined], [123, undefined], [null, undefined],
  ])('%p -> %p', (v, exp) => {
    expect(load(mkEnv()).getOAuthPurpose({ cookies: { oauth_purpose: v } } as any)).toBe(exp);
  });
  it('undefined without cookies', () => {
    expect(load(mkEnv()).getOAuthPurpose({} as any)).toBeUndefined();
  });
});

describe('getMobileOAuthFlowId', () => {
  const h = 'a1b2c3d4'.repeat(8);
  it.each([
    [h, h],
    ['A1B2C3D4'.repeat(8), undefined],
    [h.slice(1), undefined],
    [h + 'a', undefined],
    ['g'.repeat(64), undefined],
    ['', undefined],
    [42, undefined],
    [['x'], undefined],
    [`${h}\n`, undefined],
  ])('%p -> %p', (v, exp) => {
    expect(load(mkEnv()).getMobileOAuthFlowId({ cookies: { oauth_mobile_flow: v } } as any)).toBe(exp);
  });
  it('undefined without cookies', () => {
    expect(load(mkEnv()).getMobileOAuthFlowId({} as any)).toBeUndefined();
  });
});
