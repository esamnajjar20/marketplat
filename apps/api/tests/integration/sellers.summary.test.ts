import request from 'supertest';
import { app } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { createTestUser } from '../helpers/auth.helper';
import { createTestSellerProfile } from '../helpers/sellerProfile.helper';
import { createTestAd } from '../helpers/ad.helper';

describe('Public seller summary', () => {
  afterEach(() => jest.restoreAllMocks());

  it('omits ads only on request and keeps public metadata and payment redaction', async () => {
    const user = await createTestUser();
    const profile = await createTestSellerProfile(user.id);
    await createTestAd(user.id);
    await prisma.sellerProfile.update({
      where: { id: profile.id },
      data: {
        paymentMethods: [
          { id: 'bank', kind: 'bank', label: 'Bank', accountNumber: 'test-private' },
        ],
      },
    });
    const path = `/api/v1/sellers/${profile.id}`;
    const legacy = await request(app).get(path).expect(200);
    expect(legacy.body).toMatchObject({ data: { userId: user.id, ads: [expect.any(Object)] } });

    const loadFull = jest.spyOn(sellersRepository, 'findPublicProfile');
    const summary = await request(app).get(`${path}?includeAds=false`).expect(200);
    expect(loadFull).not.toHaveBeenCalled();
    expect(summary.body).toMatchObject({
      data: { userId: user.id, paymentMethods: [{ id: 'bank', kind: 'bank', label: 'Bank' }] },
    });
    expect(JSON.stringify(summary.body)).not.toContain('test-private');
    expect(summary.body).not.toHaveProperty('data.ads');
    const explicitFull = await request(app).get(`${path}?includeAds=true`).expect(200);
    expect(explicitFull.body).toEqual(legacy.body);
  });

  it('keeps unavailable profiles unavailable in the summary', async () => {
    const user = await createTestUser();
    const profile = await createTestSellerProfile(user.id, { suspended: true });
    await request(app).get(`/api/v1/sellers/${profile.id}?includeAds=false`).expect(403);
    await request(app).get('/api/v1/sellers/nonexistent?includeAds=false').expect(404);
  });
});
