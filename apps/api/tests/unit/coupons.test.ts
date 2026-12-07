import express from 'express';
import request from 'supertest';
import { Prisma } from '@prisma/client';

const coupon = {
  findUnique: jest.fn(),
  findMany: jest.fn(),
  count: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
};
jest.mock('../../src/config/prisma', () => ({ prisma: { coupon } }));
jest.mock('../../src/middlewares/auth.middleware', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    if (req.headers['x-anon']) return next();
    req.user = { userId: 'u1', role: 'USER' };
    next();
  },
}));
const requireStoreAccess = jest.fn();
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({
  requireStoreAccess: (...a: unknown[]) => requireStoreAccess(...a),
}));

import { couponsRouter, couponsService } from '../../src/modules/commerce/coupons/coupons';
import { errorMiddleware } from '../../src/middlewares/error.middleware';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  storeId: 's1',
  code: 'SAVE10',
  isActive: true,
  discountType: 'PERCENTAGE',
  discountValue: new Prisma.Decimal(10),
  minPurchase: null,
  startsAt: null,
  endsAt: null,
  maxUses: null,
  usageCount: 0,
  ...over,
});

const app = express();
app.use(express.json());
app.use('/coupons', couponsRouter);
app.use(errorMiddleware as any);

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });

beforeEach(() => {
  jest.clearAllMocks();
  requireStoreAccess.mockResolvedValue(undefined);
});

describe('couponsService.list', () => {
  it('checks store access and returns the newest 100', async () => {
    coupon.findMany.mockResolvedValue([row()]);
    const out = await couponsService.list('u1', 's1');
    expect(requireStoreAccess).toHaveBeenCalledWith('u1', 's1', 'managePromotions');
    expect(coupon.findMany).toHaveBeenCalledWith({
      where: { storeId: 's1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    expect(out).toHaveLength(1);
  });
  it('does not query when access is refused', async () => {
    requireStoreAccess.mockRejectedValue(new Error('forbidden'));
    await expect(couponsService.list('u1', 's1')).rejects.toThrow('forbidden');
    expect(coupon.findMany).not.toHaveBeenCalled();
  });
});

describe('couponsService.create', () => {
  const input: any = { storeId: 's1', code: 'SAVE10', discountType: 'PERCENTAGE', discountValue: 10 };
  it('creates under the limit', async () => {
    coupon.count.mockResolvedValue(99);
    coupon.create.mockResolvedValue(row());
    await expect(couponsService.create('u1', input)).resolves.toMatchObject({ id: 'c1' });
    expect(coupon.create).toHaveBeenCalledWith({ data: input });
  });
  it('rejects at the 100 coupon limit', async () => {
    coupon.count.mockResolvedValue(100);
    await expect(couponsService.create('u1', input)).rejects.toMatchObject({
      code: 'COUPON_LIMIT_REACHED',
    });
    expect(coupon.create).not.toHaveBeenCalled();
  });
  it('maps a unique violation to COUPON_CODE_EXISTS', async () => {
    coupon.count.mockResolvedValue(0);
    coupon.create.mockRejectedValue(p2002());
    await expect(couponsService.create('u1', input)).rejects.toMatchObject({
      code: 'COUPON_CODE_EXISTS',
    });
  });
  it('rethrows other database errors unchanged', async () => {
    coupon.count.mockResolvedValue(0);
    const boom = new Error('db down');
    coupon.create.mockRejectedValue(boom);
    await expect(couponsService.create('u1', input)).rejects.toBe(boom);
  });
  it('rethrows a known error with another code', async () => {
    coupon.count.mockResolvedValue(0);
    const e = new Prisma.PrismaClientKnownRequestError('x', { code: 'P2003', clientVersion: 'x' });
    coupon.create.mockRejectedValue(e);
    await expect(couponsService.create('u1', input)).rejects.toBe(e);
  });
});

describe('couponsService.update', () => {
  it('404s for a missing coupon', async () => {
    coupon.findUnique.mockResolvedValue(null);
    await expect(couponsService.update('u1', 'c1', {} as any)).rejects.toMatchObject({
      code: 'COUPON_NOT_FOUND',
    });
  });
  it('checks access on the coupon store', async () => {
    coupon.findUnique.mockResolvedValue(row());
    coupon.update.mockResolvedValue(row());
    await couponsService.update('u1', 'c1', { isActive: false } as any);
    expect(requireStoreAccess).toHaveBeenCalledWith('u1', 's1', 'managePromotions');
    expect(coupon.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { isActive: false } });
  });
  it('rejects a stored percentage pushed over 100 by a type change', async () => {
    coupon.findUnique.mockResolvedValue(
      row({ discountType: 'FIXED_AMOUNT', discountValue: new Prisma.Decimal(150) })
    );
    await expect(
      couponsService.update('u1', 'c1', { discountType: 'PERCENTAGE' } as any)
    ).rejects.toMatchObject({ code: 'INVALID_DISCOUNT' });
    expect(coupon.update).not.toHaveBeenCalled();
  });
  it('rejects a value over 100 on a stored percentage coupon', async () => {
    coupon.findUnique.mockResolvedValue(row());
    await expect(
      couponsService.update('u1', 'c1', { discountValue: 101 } as any)
    ).rejects.toMatchObject({ code: 'INVALID_DISCOUNT' });
  });
  it('allows a fixed amount above 100', async () => {
    coupon.findUnique.mockResolvedValue(row({ discountType: 'FIXED_AMOUNT' }));
    coupon.update.mockResolvedValue(row());
    await couponsService.update('u1', 'c1', { discountValue: 500 } as any);
    expect(coupon.update).toHaveBeenCalled();
  });
  it('rejects an end before the stored start', async () => {
    coupon.findUnique.mockResolvedValue(row({ startsAt: new Date('2026-06-10') }));
    await expect(
      couponsService.update('u1', 'c1', { endsAt: new Date('2026-06-01') } as any)
    ).rejects.toMatchObject({ code: 'INVALID_WINDOW' });
  });
  it('rejects a start after the stored end', async () => {
    coupon.findUnique.mockResolvedValue(row({ endsAt: new Date('2026-06-01') }));
    await expect(
      couponsService.update('u1', 'c1', { startsAt: new Date('2026-06-10') } as any)
    ).rejects.toMatchObject({ code: 'INVALID_WINDOW' });
  });
  it('rejects equal start and end', async () => {
    coupon.findUnique.mockResolvedValue(row());
    const d = new Date('2026-06-01');
    await expect(
      couponsService.update('u1', 'c1', { startsAt: d, endsAt: d } as any)
    ).rejects.toMatchObject({ code: 'INVALID_WINDOW' });
  });
  it('lets null clear a stored window bound', async () => {
    coupon.findUnique.mockResolvedValue(
      row({ startsAt: new Date('2026-06-10'), endsAt: new Date('2026-06-20') })
    );
    coupon.update.mockResolvedValue(row());
    await couponsService.update('u1', 'c1', { endsAt: null } as any);
    expect(coupon.update).toHaveBeenCalled();
  });
});

describe('couponsService.remove', () => {
  it('404s when missing', async () => {
    coupon.findUnique.mockResolvedValue(null);
    await expect(couponsService.remove('u1', 'c1')).rejects.toMatchObject({ code: 'COUPON_NOT_FOUND' });
    expect(coupon.delete).not.toHaveBeenCalled();
  });
  it('deletes after the access check', async () => {
    coupon.findUnique.mockResolvedValue(row());
    coupon.delete.mockResolvedValue(row());
    await couponsService.remove('u1', 'c1');
    expect(requireStoreAccess).toHaveBeenCalledWith('u1', 's1', 'managePromotions');
    expect(coupon.delete).toHaveBeenCalledWith({ where: { id: 'c1' } });
  });
  it('does not delete when access is refused', async () => {
    coupon.findUnique.mockResolvedValue(row());
    requireStoreAccess.mockRejectedValue(new Error('no'));
    await expect(couponsService.remove('u1', 'c1')).rejects.toThrow('no');
    expect(coupon.delete).not.toHaveBeenCalled();
  });
});

describe('couponsService.resolve', () => {
  it('normalizes the code and computes the discount without consuming a use', async () => {
    coupon.findUnique.mockResolvedValue(row());
    const out = await couponsService.resolve('s1', '  save10 ', 200);
    expect(coupon.findUnique).toHaveBeenCalledWith({
      where: { storeId_code: { storeId: 's1', code: 'SAVE10' } },
    });
    expect(out.discount).toBe(20);
    expect(coupon.update).not.toHaveBeenCalled();
  });
  it('404s for an unknown code', async () => {
    coupon.findUnique.mockResolvedValue(null);
    await expect(couponsService.resolve('s1', 'x', 10)).rejects.toMatchObject({
      code: 'COUPON_NOT_FOUND',
    });
  });
  it.each([
    ['inactive', { isActive: false }, 'COUPON_INACTIVE'],
    ['not started', { startsAt: new Date(Date.now() + 86_400_000) }, 'COUPON_NOT_STARTED'],
    ['expired', { endsAt: new Date(Date.now() - 86_400_000) }, 'COUPON_EXPIRED'],
    ['exhausted', { maxUses: 2, usageCount: 2 }, 'COUPON_EXHAUSTED'],
    ['below minimum', { minPurchase: new Prisma.Decimal(500) }, 'COUPON_MIN_PURCHASE'],
  ])('rejects a %s coupon', async (_n, over, code) => {
    coupon.findUnique.mockResolvedValue(row(over));
    await expect(couponsService.resolve('s1', 'save10', 100)).rejects.toMatchObject({ code });
  });
  it('applies a fixed amount capped at the subtotal', async () => {
    coupon.findUnique.mockResolvedValue(
      row({ discountType: 'FIXED_AMOUNT', discountValue: new Prisma.Decimal(50) })
    );
    expect((await couponsService.resolve('s1', 'a', 30)).discount).toBe(30);
  });
  it('converts a decimal minimum to a number for the rule check', async () => {
    coupon.findUnique.mockResolvedValue(row({ minPurchase: new Prisma.Decimal('99.5') }));
    await expect(couponsService.resolve('s1', 'a', 99.49)).rejects.toMatchObject({
      code: 'COUPON_MIN_PURCHASE',
    });
    await expect(couponsService.resolve('s1', 'a', 99.5)).resolves.toBeTruthy();
  });
});

describe('couponsService.preview', () => {
  it('uses the manageProducts permission and rounds the total', async () => {
    coupon.findUnique.mockResolvedValue(row());
    const out = await couponsService.preview('u1', { storeId: 's1', code: 'SAVE10', subtotal: 33.33 });
    expect(requireStoreAccess).toHaveBeenCalledWith('u1', 's1', 'manageProducts');
    expect(out).toEqual({ couponId: 'c1', code: 'SAVE10', discount: 3.33, total: 30 });
  });
});

describe('couponsService.consume and release', () => {
  it('consumes when exactly one row updates', async () => {
    const tx: any = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await expect(couponsService.consume(tx, 'c1')).resolves.toBeUndefined();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
  it.each([0, 2])('throws COUPON_EXHAUSTED when %s rows update', async n => {
    const tx: any = { $executeRaw: jest.fn().mockResolvedValue(n) };
    await expect(couponsService.consume(tx, 'c1')).rejects.toMatchObject({ code: 'COUPON_EXHAUSTED' });
  });
  it('release runs one guarded update', async () => {
    const tx: any = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await couponsService.release(tx, 'c1');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe('coupons router', () => {
  it('GET / requires storeId', async () => {
    const res = await request(app).get('/coupons');
    expect(res.status).toBe(400);
  });
  it('GET / lists', async () => {
    coupon.findMany.mockResolvedValue([row()]);
    const res = await request(app).get('/coupons?storeId=s1');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Coupons fetched');
    expect(res.body.data).toHaveLength(1);
  });
  it('rejects an unauthenticated call', async () => {
    coupon.findMany.mockResolvedValue([]);
    const res = await request(app).get('/coupons?storeId=s1').set('x-anon', '1');
    expect(res.status).toBe(401);
  });
  it('POST / creates and uppercases the code', async () => {
    coupon.count.mockResolvedValue(0);
    coupon.create.mockImplementation(async ({ data }: any) => row({ code: data.code }));
    const res = await request(app)
      .post('/coupons')
      .send({ storeId: 's1', code: ' sale20 ', discountType: 'PERCENTAGE', discountValue: 20 });
    expect(res.status).toBe(201);
    expect(res.body.data.code).toBe('SALE20');
  });
  it.each([
    ['short code', { code: 'ab' }],
    ['bad characters', { code: 'bad code!' }],
    ['percent over 100', { discountValue: 120 }],
    ['zero value', { discountValue: 0 }],
    ['end before start', { startsAt: '2026-06-10', endsAt: '2026-06-01' }],
    ['unknown type', { discountType: 'BOGO' }],
  ])('POST / rejects %s', async (_n, over) => {
    const res = await request(app)
      .post('/coupons')
      .send({ storeId: 's1', code: 'SAVE10', discountType: 'PERCENTAGE', discountValue: 10, ...over });
    expect(res.status).toBe(400);
    expect(coupon.create).not.toHaveBeenCalled();
  });
  it('POST / returns 409 for a duplicate code', async () => {
    coupon.count.mockResolvedValue(0);
    coupon.create.mockRejectedValue(p2002());
    const res = await request(app)
      .post('/coupons')
      .send({ storeId: 's1', code: 'SAVE10', discountType: 'FIXED_AMOUNT', discountValue: 5 });
    expect(res.status).toBe(409);
  });
  it('POST /preview returns the discount', async () => {
    coupon.findUnique.mockResolvedValue(row());
    const res = await request(app).post('/coupons/preview').send({ storeId: 's1', code: 'save10', subtotal: 100 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ discount: 10, total: 90 });
  });
  it('POST /preview rejects a non-positive subtotal', async () => {
    const res = await request(app).post('/coupons/preview').send({ storeId: 's1', code: 'save10', subtotal: 0 });
    expect(res.status).toBe(400);
  });
  it('PATCH /:id updates', async () => {
    coupon.findUnique.mockResolvedValue(row());
    coupon.update.mockResolvedValue(row({ discountValue: new Prisma.Decimal(20) }));
    const res = await request(app).patch('/coupons/c1').send({ discountValue: 20 });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Coupon updated');
  });
  it('PATCH /:id rejects an empty body', async () => {
    const res = await request(app).patch('/coupons/c1').send({});
    expect(res.status).toBe(400);
  });
  it('PATCH /:id returns 404 for an unknown coupon', async () => {
    coupon.findUnique.mockResolvedValue(null);
    const res = await request(app).patch('/coupons/zzz').send({ isActive: false });
    expect(res.status).toBe(404);
  });
  it('DELETE /:id removes', async () => {
    coupon.findUnique.mockResolvedValue(row());
    coupon.delete.mockResolvedValue(row());
    const res = await request(app).delete('/coupons/c1');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Coupon deleted');
  });
  it('DELETE /:id returns 404 for an unknown coupon', async () => {
    coupon.findUnique.mockResolvedValue(null);
    const res = await request(app).delete('/coupons/zzz');
    expect(res.status).toBe(404);
  });
});
