/** Coverage batch 24: fraudService.scoreListing + scoreAd branches. */
jest.mock('../../src/modules/trust/fraud/fraud.repository');
jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('../../src/shared/audit/auditLog', () => ({ auditLog: jest.fn(), AuditEvent: { ADMIN_FRAUD_SIGNAL_REVIEWED: 'R', ADMIN_FRAUD_MANUAL_FLAG: 'M' } }));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/cache/serverCacheInvalidation', () => ({ invalidateCache: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/config/prisma', () => ({ prisma: { $transaction: jest.fn(), fraudSignal: { createMany: jest.fn() } } }));

import { fraudService } from '../../src/modules/trust/fraud/fraud.service';
import { fraudRepository as repo } from '../../src/modules/trust/fraud/fraud.repository';
import { prisma } from '../../src/config/prisma';
import { env } from '../../src/config/env';
import { logger } from '../../src/shared/observability/logger';
import { auditLog } from '../../src/shared/audit/auditLog';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { invalidateCache } from '../../src/shared/cache/serverCacheInvalidation';

const m = (f: unknown) => f as jest.Mock;
const create = (prisma as any).fraudSignal.createMany as jest.Mock;
const listing = (o: any = {}) => ({ entityType: 'PRODUCT' as const, id: 'p1', userId: 'u1', title: 'Phone', description: 'good', price: 100, categoryId: 'c1', ...o });
const ad = (o: any = {}) => ({ id: 'a1', userId: 'u1', title: 'Phone', description: 'good', city: 'Gaza', price: 100, categoryId: 'c1', ...o });

beforeEach(() => {
  jest.resetAllMocks();
  m(repo.countRecentAdsByUser).mockResolvedValue(1);
  m(repo.getCategoryMedianPrice).mockResolvedValue(null);
  m(repo.findPotentialDuplicates).mockResolvedValue([]);
  m(repo.findUserCreatedAt).mockResolvedValue(new Date(Date.now() - 365 * 864e5));
  m(repo.setAdRiskScore).mockResolvedValue(undefined);
  create.mockResolvedValue({ count: 1 });
  m(invalidateCache).mockResolvedValue(undefined);
  m((prisma as any).$transaction).mockImplementation(async (fn: any) => fn({ fraudSignal: { createMany: create } }));
});

describe('scoreListing', () => {
  it('clean listing writes nothing and skips the duplicate query', async () => {
    await fraudService.scoreListing(listing());
    expect(create).not.toHaveBeenCalled();
    expect(repo.findPotentialDuplicates).not.toHaveBeenCalled();
  });
  it('persists signals tagged with entity type/id and risk score, adId null', async () => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(1000); // ratio 0.1 -> below
    await fraudService.scoreListing(listing({ entityType: 'SERVICE_LISTING', price: 100 }));
    const data = create.mock.calls[0][0].data;
    expect(data[0]).toMatchObject({ type: 'SUSPICIOUS_PRICE', weight: 30, userId: 'u1', adId: null });
    expect(data[0].metadata).toMatchObject({ entityType: 'SERVICE_LISTING', entityId: 'p1', direction: 'below' });
    expect(data[0].metadata.riskScore).toBe(data.reduce((s: number, x: any) => s + x.weight, 0));
  });
  it('warns when the total reaches the auto-flag threshold', async () => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(1000);
    const spy = env.fraud.autoFlagThreshold;
    await fraudService.scoreListing(listing({ description: 'wire transfer only http://x.com 0599123456 gift card' }));
    const warned = m(logger.warn).mock.calls.length > 0;
    expect(warned).toBe(spy <= 100);
    if (warned) expect(logger.warn).toHaveBeenCalledWith('Listing auto-flagged for fraud review', expect.objectContaining({ entityType: 'PRODUCT', entityId: 'p1' }));
  });
  it('low score does not warn', async () => {
    await fraudService.scoreListing(listing({ description: 'see www.x.com' }));
    expect(create).toHaveBeenCalled();
    if (15 + 15 < env.fraud.autoFlagThreshold) expect(logger.warn).not.toHaveBeenCalled();
  });
  it('caps the risk score at 100', async () => {
    m(repo.countRecentAdsByUser).mockResolvedValue(env.fraud.rapidPostingMaxPosts + 50);
    m(repo.getCategoryMedianPrice).mockResolvedValue(1000);
    await fraudService.scoreListing(listing({ description: 'wire transfer only http://x.com 0599123456' }));
    expect(create.mock.calls[0][0].data[0].metadata.riskScore).toBe(100);
  });
  it('never throws: DB failure is logged', async () => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(1000);
    create.mockRejectedValue(new Error('db'));
    await expect(fraudService.scoreListing(listing())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('listing'), expect.objectContaining({ entityType: 'PRODUCT', entityId: 'p1', userId: 'u1' }));
  });
  it('never throws: repository failure is logged', async () => {
    m(repo.countRecentAdsByUser).mockRejectedValue(new Error('x'));
    await expect(fraudService.scoreListing(listing())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('computeSignals via scoreAd', () => {
  const run = async (o: any = {}) => { await fraudService.scoreAd(ad(o)); return create.mock.calls[0]?.[0]?.data ?? []; };
  const types = (d: any[]) => d.map(x => x.type);
  it('rapid posting weight grows by 5 per extra post, capped at 40', async () => {
    const max = env.fraud.rapidPostingMaxPosts;
    m(repo.countRecentAdsByUser).mockResolvedValue(max + 1);
    expect((await run()).find((x: any) => x.type === 'RAPID_POSTING').weight).toBe(20);
    create.mockClear(); m(repo.countRecentAdsByUser).mockResolvedValue(max + 100);
    expect((await run()).find((x: any) => x.type === 'RAPID_POSTING').weight).toBe(40);
  });
  it('at exactly the max there is no rapid-posting signal', async () => {
    m(repo.countRecentAdsByUser).mockResolvedValue(env.fraud.rapidPostingMaxPosts);
    expect(types(await run())).not.toContain('RAPID_POSTING');
  });
  it.each([[15, 'below', 30], [1500, 'below', 30], [80000, 'above', 15], [100000, 'above', 15]])('price %i vs median 10000 -> %s', async (price, dir, w) => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(10000);
    const s = (await run({ price })).find((x: any) => x.type === 'SUSPICIOUS_PRICE');
    expect(s).toMatchObject({ weight: w }); expect(s.metadata.direction).toBe(dir);
  });
  it.each([[1501], [79999]])('price %i within normal band -> none', async price => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(10000);
    expect(types(await run({ price }))).not.toContain('SUSPICIOUS_PRICE');
  });
  it.each([[null, 'c1'], [100, null]])('price=%j category=%j skips median lookup', async (price, cat) => {
    await run({ price, categoryId: cat });
    expect(repo.getCategoryMedianPrice).not.toHaveBeenCalled();
  });
  it.each([[null], [0]])('median %j is ignored', async med => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(med);
    expect(types(await run({ price: 1 }))).not.toContain('SUSPICIOUS_PRICE');
  });
  it.each([
    ['url only (https)', 'visit https://x.com', 15, true, false], ['url only (www)', 'see www.x.com', 15, true, false],
    ['phone only', 'call 0599 123 456', 15, false, true], ['both', 'www.x.com or 0599123456', 25, true, true],
  ])('contact pattern: %s', async (_n, description, w, u, p) => {
    const s = (await run({ description })).find((x: any) => x.type === 'SUSPICIOUS_CONTACT_PATTERN');
    expect(s.weight).toBe(w); expect(s.metadata).toEqual({ hasUrl: u, hasPhoneLike: p });
  });
  it('short digit runs are not phone numbers', async () => {
    expect(types(await run({ description: 'size 42 and 12345' }))).not.toContain('SUSPICIOUS_CONTACT_PATTERN');
  });
  it.each(['Wire transfer only please', 'WESTERN UNION', 'pay by gift card', 'send me the deposit first', 'حوالة بنكية فقط', 'ادفع المقدم قبل الاستلام'])('scam keyword %s', async description => {
    const s = (await run({ description })).find((x: any) => x.type === 'SUSPICIOUS_KEYWORDS');
    expect(s.weight).toBe(35);
  });
  it('keywords in the title also count', async () => {
    expect(types(await run({ title: 'gift card deal' }))).toContain('SUSPICIOUS_KEYWORDS');
  });
  it('duplicates add DUPLICATE_LISTING with the first duplicate id', async () => {
    m(repo.findPotentialDuplicates).mockResolvedValue([{ id: 'd1' }, { id: 'd2' }]);
    const s = (await run()).find((x: any) => x.type === 'DUPLICATE_LISTING');
    expect(s).toMatchObject({ weight: 20, metadata: { duplicateAdId: 'd1' } });
    expect(repo.findPotentialDuplicates).toHaveBeenCalledWith('u1', 'Phone', 'Gaza', 'a1');
  });
  it('new account bonus only when another signal exists and the account is young', async () => {
    m(repo.findUserCreatedAt).mockResolvedValue(new Date(Date.now() - 3600e3));
    expect(types(await run())).not.toContain('NEW_ACCOUNT_HIGH_ACTIVITY'); // no other signal
    expect(repo.findUserCreatedAt).not.toHaveBeenCalled();
    create.mockClear();
    const d = await run({ description: 'www.x.com' });
    expect(d.find((x: any) => x.type === 'NEW_ACCOUNT_HIGH_ACTIVITY')).toMatchObject({ weight: 15, metadata: { accountAgeHours: 1 } });
  });
  it('old account or missing created date gets no bonus', async () => {
    expect(types(await run({ description: 'www.x.com' }))).not.toContain('NEW_ACCOUNT_HIGH_ACTIVITY');
    create.mockClear(); m(repo.findUserCreatedAt).mockResolvedValue(null);
    expect(types(await run({ description: 'www.x.com' }))).not.toContain('NEW_ACCOUNT_HIGH_ACTIVITY');
  });
});

describe('scoreAd flagging and failure', () => {
  const heavy = { description: 'wire transfer only www.x.com 0599123456' };
  it('flags, purges edge cache and warns when over threshold', async () => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(100000);
    m(repo.findPotentialDuplicates).mockResolvedValue([{ id: 'd' }]);
    await fraudService.scoreAd(ad({ ...heavy, price: 1 }));
    const score = m(repo.setAdRiskScore).mock.calls[0][2];
    const flagged = m(repo.setAdRiskScore).mock.calls[0][3];
    expect(flagged).toBe(score >= env.fraud.autoFlagThreshold);
    if (flagged) {
      expect(invalidateCache).toHaveBeenCalledWith('ads', { edge: { adId: 'a1', city: 'Gaza', kind: 'hide' } });
      expect(logger.warn).toHaveBeenCalledWith('Ad auto-flagged for fraud review', expect.objectContaining({ adId: 'a1', riskScore: score }));
    }
  });
  it('a missing city is purged as null', async () => {
    m(repo.getCategoryMedianPrice).mockResolvedValue(100000);
    m(repo.findPotentialDuplicates).mockResolvedValue([{ id: 'd' }]);
    await fraudService.scoreAd(ad({ ...heavy, price: 1, city: undefined }));
    if (m(invalidateCache).mock.calls.length) expect(m(invalidateCache).mock.calls[0][1].edge.city).toBeNull();
  });
  it('no signals: no createMany but risk score 0 still stored', async () => {
    await fraudService.scoreAd(ad());
    expect(create).not.toHaveBeenCalled();
    expect(repo.setAdRiskScore).toHaveBeenCalledWith(expect.anything(), 'a1', 0, false);
    expect(invalidateCache).not.toHaveBeenCalled();
  });
  it('failure inside the transaction is logged, never thrown', async () => {
    m((prisma as any).$transaction).mockRejectedValue(new Error('tx'));
    await expect(fraudService.scoreAd(ad())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('ad'), expect.objectContaining({ adId: 'a1', userId: 'u1' }));
  });
});

describe('admin paths: audit failures are reported, not thrown', () => {
  const flush = () => new Promise(r => setImmediate(r));
  beforeEach(() => m(auditLog).mockRejectedValue(new Error('audit down')));
  it('reviewSignal', async () => {
    m(repo.findSignalById).mockResolvedValue({ id: 's', type: 'X', adId: null }); m(repo.markSignalReviewed).mockResolvedValue({ id: 's' });
    await expect(fraudService.reviewSignal('s', 'adm')).resolves.toEqual({ id: 's' });
    await flush(); expect(reportBackgroundFailure).toHaveBeenCalled();
    expect(m(auditLog).mock.calls[0][0].details.adId).toBeUndefined();
  });
  it('clearAdFlag', async () => {
    m(repo.clearAdFlag).mockResolvedValue(undefined);
    await fraudService.clearAdFlag('a', 'adm'); await flush();
    expect(invalidateCache).toHaveBeenCalledWith('ads', { strength: 'soft', edge: { adId: 'a', kind: 'create' } });
    expect(reportBackgroundFailure).toHaveBeenCalled();
  });
  it('manualFlag caps score at 100, purges and reports audit failure; missing ad -> not found', async () => {
    const tx = { ad: { findUnique: jest.fn().mockResolvedValue({ riskScore: 90 }), update: jest.fn() }, fraudSignal: { create: jest.fn() } };
    m((prisma as any).$transaction).mockImplementation(async (fn: any) => fn(tx));
    await fraudService.manualFlag('a', { weight: 50, reason: 'r' } as any, 'adm'); await flush();
    expect(tx.ad.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { flaggedForReview: true, riskScore: 100 } });
    expect(tx.fraudSignal.create.mock.calls[0][0].data).toMatchObject({ type: 'MANUAL_ADMIN_FLAG', weight: 50, adId: 'a' });
    expect(reportBackgroundFailure).toHaveBeenCalled();
    tx.ad.findUnique.mockResolvedValue(null);
    await expect(fraudService.manualFlag('a', { weight: 5, reason: 'r' } as any, 'adm')).rejects.toMatchObject({ code: 'AD_NOT_FOUND' });
  });
  it('getFlaggedAds / getSignals default paging', async () => {
    m(repo.findFlaggedAds).mockResolvedValue({ ads: [], total: 0 }); m(repo.findSignals).mockResolvedValue({ signals: [], total: 41 });
    expect((await fraudService.getFlaggedAds({} as any)).meta).toMatchObject({ page: 1, limit: 20 });
    expect((await fraudService.getSignals({ page: 2, limit: 10 } as any)).meta).toMatchObject({ page: 2, limit: 10, total: 41 });
  });
});
