export {};
jest.mock('../../src/config/env', () => ({ env: { email: { verificationGating: false } } }));
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { getOrFetch: jest.fn(), invalidate: jest.fn() } }));
const load = (gating: boolean) => {
  jest.resetModules();
  require('../../src/config/env').env.email.verificationGating = gating;
  const mod = require('../../src/middlewares/requireVerifiedEmail.middleware');
  const cache = require('../../src/shared/cache/userCache').userCache;
  cache.getOrFetch.mockReset(); cache.invalidate.mockReset();
  return { mw: mod.requireVerifiedEmail as any, cache };
};
const req = (u: any = { userId: 'u1' }) => ({ user: u }) as any;

describe('requireVerifiedEmail', () => {
  it('is a pass-through when gating is disabled (no cache read)', async () => {
    const { mw, cache } = load(false);
    const next = jest.fn();
    await mw(req(), {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(cache.getOrFetch).not.toHaveBeenCalled();
  });
  describe('gating enabled', () => {
    it('forwards 401 without a user', async () => {
      const { mw } = load(true);
      const next = jest.fn();
      await mw(req(null), {}, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    });
    it('lets verified users through', async () => {
      const { mw, cache } = load(true);
      cache.getOrFetch.mockResolvedValue({ emailVerified: true });
      const next = jest.fn();
      await mw(req(), {}, next);
      expect(next).toHaveBeenCalledWith();
    });
    it('blocks unverified users with EMAIL_NOT_VERIFIED', async () => {
      const { mw, cache } = load(true);
      cache.getOrFetch.mockResolvedValue({ emailVerified: false });
      const next = jest.fn();
      await mw(req(), {}, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: 'EMAIL_NOT_VERIFIED', statusCode: 403 }));
    });
    it('fails open when the cache returns nothing', async () => {
      const { mw, cache } = load(true);
      cache.getOrFetch.mockResolvedValue(null);
      const next = jest.fn();
      await mw(req(), {}, next);
      expect(next).toHaveBeenCalledWith();
    });
    it('stale cache shape is invalidated and refetched once', async () => {
      const { mw, cache } = load(true);
      cache.getOrFetch.mockResolvedValueOnce({}).mockResolvedValueOnce({ emailVerified: true });
      const next = jest.fn();
      await mw(req(), {}, next);
      expect(cache.invalidate).toHaveBeenCalledWith('u1');
      expect(cache.getOrFetch).toHaveBeenCalledTimes(2);
      expect(next).toHaveBeenCalledWith();
    });
    it('stale shape that refetches as unverified is blocked; refetch null fails open', async () => {
      const { mw, cache } = load(true);
      cache.getOrFetch.mockResolvedValueOnce({}).mockResolvedValueOnce({ emailVerified: false });
      const n1 = jest.fn();
      await mw(req(), {}, n1);
      expect(n1).toHaveBeenCalledWith(expect.objectContaining({ code: 'EMAIL_NOT_VERIFIED' }));
      cache.getOrFetch.mockResolvedValueOnce({}).mockResolvedValueOnce(null);
      const n2 = jest.fn();
      await mw(req(), {}, n2);
      expect(n2).toHaveBeenCalledWith();
    });
    it('forwards cache errors', async () => {
      const { mw, cache } = load(true);
      const e = new Error('redis');
      cache.getOrFetch.mockRejectedValue(e);
      const next = jest.fn();
      await mw(req(), {}, next);
      expect(next).toHaveBeenCalledWith(e);
    });
  });
});
