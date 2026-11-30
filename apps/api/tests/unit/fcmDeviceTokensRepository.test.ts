import { fcmDeviceTokensRepository } from '../../src/shared/notifications/fcmDeviceTokensRepository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    fcmDeviceToken: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

describe('fcmDeviceTokensRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns an atomically upserted device token', async () => {
    const input = { userId: 'user-1', token: 'fcm-token', platform: 'android' };
    const row = { id: 'device-1', ...input };
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([row]);

    await expect(fcmDeviceTokensRepository.upsert(input)).resolves.toEqual(row);
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.fcmDeviceToken.findFirst).not.toHaveBeenCalled();
  });

  it('uses an owner-scoped read when the timestamp update is throttled', async () => {
    const input = { userId: 'user-1', token: 'fcm-token', platform: 'android' };
    const row = { id: 'device-1', ...input };
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
    (prisma.fcmDeviceToken.findFirst as jest.Mock).mockResolvedValue(row);

    await expect(fcmDeviceTokensRepository.upsert(input)).resolves.toEqual(row);
    expect(prisma.fcmDeviceToken.findFirst).toHaveBeenCalledWith({
      where: { token: input.token, userId: input.userId, platform: input.platform },
    });
  });
});
