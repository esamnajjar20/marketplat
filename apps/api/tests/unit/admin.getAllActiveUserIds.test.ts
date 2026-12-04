import { adminService } from '../../src/modules/platform/admin/admin.service';
import { prisma } from '../../src/config/prisma';
import { createTestUser } from '../helpers/auth.helper';

// No database in the unit run: the prisma module is mocked with an
// in-memory user store, so createTestUser and prisma.user.update write
// to it and iterateActiveUserIdBatches pages through the same store.
const users = new Map<string, { id: string; email: string; isActive: boolean }>();
let userSeq = 0;
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    user: {
      create: jest.fn(async ({ data }: any) => {
        const user = { id: `user-${String(++userSeq).padStart(4, '0')}`, isActive: true, ...data };
        users.set(user.id, user);
        return user;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const user = users.get(where.id);
        if (!user) throw new Error(`user ${where.id} not found`);
        Object.assign(user, data);
        return user;
      }),
      findMany: jest.fn(async ({ where, take }: any = {}) => {
        const rows = [...users.values()]
          .filter(u => {
            if (where?.isActive !== undefined && u.isActive !== where.isActive) return false;
            if (where?.id?.gt && u.id <= where.id.gt) return false;
            return true;
          })
          .sort((a, b) => (a.id < b.id ? -1 : 1));
        return rows.slice(0, take ?? rows.length).map(u => ({ id: u.id }));
      }),
    },
  },
}));

describe('adminService.iterateActiveUserIdBatches', () => {
  it('yields stable keyset batches and excludes inactive users', async () => {
    const marker = Date.now();
    const active1 = await createTestUser({ email: `batch-active1-${marker}@example.com` });
    const active2 = await createTestUser({ email: `batch-active2-${marker}@example.com` });
    const inactive = await createTestUser({ email: `batch-inactive-${marker}@example.com` });
    await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });

    const batches: string[][] = [];
    for await (const batch of adminService.iterateActiveUserIdBatches(1)) batches.push(batch);
    const ids = batches.flat();

    expect(ids).toEqual([...ids].sort());
    expect(ids).toContain(active1.id);
    expect(ids).toContain(active2.id);
    expect(ids).not.toContain(inactive.id);
    expect(batches.every(batch => batch.length === 1)).toBe(true);
  });
});
