import request from 'supertest';
import { app } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { createTestAd } from '../helpers/ad.helper';
import { createTestUser } from '../helpers/auth.helper';
import { createTestSellerProfile } from '../helpers/sellerProfile.helper';

describe('Standalone seller rating uniqueness', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns one 201 and one ALREADY_RATED for two concurrent standalone ratings', async () => {
    const owner = await createTestUser();
    const seller = await createTestSellerProfile(owner.id);
    const rater = await createTestUser();
    const lookup = prisma.sellerRating.findFirst.bind(prisma.sellerRating);
    const ratingReader: { findFirst: (args: Parameters<typeof lookup>[0]) => Promise<unknown> } =
      prisma.sellerRating;
    let checked = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const spy = jest.spyOn(ratingReader, 'findFirst').mockImplementation(async args => {
      const result = await lookup(args);
      if (++checked === 2) release();
      await gate;
      return result;
    });

    const path = `/api/v1/sellers/${seller.id}/ratings`;
    const results = await Promise.all(
      [4, 5].map(score =>
        request(app).post(path).set('Authorization', `Bearer ${rater.accessToken}`).send({ score })
      )
    );
    expect(spy).toHaveBeenCalledTimes(2);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    const body = results.find(result => result.status === 409)!.body as {
      error?: { code?: string };
      code?: string;
    };
    expect(body.error?.code ?? body.code).toBe('ALREADY_RATED');
    expect(
      await prisma.sellerRating.count({
        where: { sellerProfileId: seller.id, raterId: rater.id, adId: null },
      })
    ).toBe(1);
  });

  it('keeps different ads and different raters independent', async () => {
    const owner = await createTestUser();
    const seller = await createTestSellerProfile(owner.id);
    const rater = await createTestUser();
    const otherRater = await createTestUser();
    const ad1 = await createTestAd(owner.id);
    const ad2 = await createTestAd(owner.id);
    const path = `/api/v1/sellers/${seller.id}/ratings`;
    const submit = (token: string, adId?: string): ReturnType<typeof request.Test.prototype.send> =>
      request(app).post(path).set('Authorization', `Bearer ${token}`).send({ score: 4, adId });
    await submit(rater.accessToken).expect(201);
    await submit(otherRater.accessToken).expect(201);
    await submit(rater.accessToken, ad1.id).expect(201);
    await submit(rater.accessToken, ad2.id).expect(201);
    await submit(otherRater.accessToken, ad1.id).expect(201);
    await submit(rater.accessToken, ad1.id).expect(409);
    expect(await prisma.sellerRating.count({ where: { sellerProfileId: seller.id } })).toBe(5);
  });

  it('keeps a formerly linked rating when its ad is hard-deleted', async () => {
    const owner = await createTestUser();
    const seller = await createTestSellerProfile(owner.id);
    const rater = await createTestUser();
    const ad = await createTestAd(owner.id);
    const path = `/api/v1/sellers/${seller.id}/ratings`;
    const auth = { Authorization: `Bearer ${rater.accessToken}` };
    await request(app).post(path).set(auth).send({ score: 4 }).expect(201);
    await request(app).post(path).set(auth).send({ score: 5, adId: ad.id }).expect(201);
    await prisma.ad.delete({ where: { id: ad.id } });
    const stored = await prisma.sellerRating.findMany({
      where: { sellerProfileId: seller.id, raterId: rater.id },
      orderBy: { score: 'asc' },
    });
    expect(stored).toMatchObject([
      { score: 4, adId: null, detachedFromAd: false },
      { score: 5, adId: null, detachedFromAd: true },
    ]);
    const publicRatings = await request(app).get(path).expect(200);
    expect(JSON.stringify(publicRatings.body)).not.toContain('detachedFromAd');
  });
});
