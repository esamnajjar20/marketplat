import request from 'supertest';
import { app } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { customersRepository } from '../../src/modules/commerce/customers/customers.repository';
import { createTestUser } from '../helpers/auth.helper';

// Both requests must finish the real pre-check before either can write.
function barrierAfterPhoneLookup(): jest.SpyInstance {
  const findByPhone = customersRepository.findByPhone;
  let arrived = 0;
  let release!: () => void;
  const bothArrived = new Promise<void>(resolve => {
    release = resolve;
  });
  const repository: {
    findByPhone: (
      ...args: Parameters<typeof findByPhone>
    ) => Promise<Awaited<ReturnType<typeof findByPhone>>>;
  } = customersRepository;
  return jest.spyOn(repository, 'findByPhone').mockImplementation(async (...args) => {
    const result = await findByPhone(...args);
    if (++arrived === 2) release();
    await bothArrived;
    return result;
  });
}

describe('Customer phone conflicts', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(['create', 'update'] as const)(
    'returns the same 409 contract for a competing %s',
    async operation => {
      const user = await createTestUser();
      const auth = { Authorization: `Bearer ${user.accessToken}` };
      const phone = '0599888777';
      const initial =
        operation === 'update'
          ? await Promise.all(
              ['First', 'Second'].map(name =>
                prisma.customer.create({
                  data: { sellerId: user.id, name, tags: [] },
                })
              )
            )
          : [];
      const lookup = barrierAfterPhoneLookup();
      const attempts =
        operation === 'create'
          ? ['First', 'Second'].map(name =>
              request(app).post('/api/v1/customers').set(auth).send({ name, phone })
            )
          : initial.map(customer =>
              request(app).patch(`/api/v1/customers/${customer.id}`).set(auth).send({ phone })
            );

      const responses = await Promise.all(attempts);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(responses.map(res => res.status).sort()).toEqual([
        operation === 'create' ? 201 : 200,
        409,
      ]);
      const rejected = responses.find(res => res.status === 409)!;
      const body = rejected.body as { error?: { code?: string }; code?: string };
      expect(body.error?.code ?? body.code).toBe('CUSTOMER_PHONE_EXISTS');
      expect(await prisma.customer.count({ where: { sellerId: user.id, phone } })).toBe(1);
    }
  );
});
