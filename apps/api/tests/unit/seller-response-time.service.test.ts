/**
 * seller-response-time.service unit coverage (coverage batch 2).
 */
import { sellerResponseTimeService } from '../../src/modules/identity/sellers/seller-response-time.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    message: { count: jest.fn(), findFirst: jest.fn() },
    sellerProfile: { findUnique: jest.fn(), update: jest.fn() },
  },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const message = prisma.message as unknown as { count: jest.Mock; findFirst: jest.Mock };
const sellerProfile = prisma.sellerProfile as unknown as {
  findUnique: jest.Mock;
  update: jest.Mock;
};

const T0 = new Date('2026-01-01T12:00:00Z');

describe('sellerResponseTimeService.recordSellerFirstReply', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is a no-op when the sender is not the seller', async () => {
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'buyer', 'seller', T0);
    expect(message.count).not.toHaveBeenCalled();
  });

  it('is a no-op when the seller already messaged in the thread', async () => {
    message.count.mockResolvedValue(2);
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    expect(sellerProfile.update).not.toHaveBeenCalled();
  });

  it('is a no-op when the buyer never messaged', async () => {
    message.count.mockResolvedValue(0);
    message.findFirst.mockResolvedValue(null);
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    expect(sellerProfile.update).not.toHaveBeenCalled();
  });

  it('sets the sample directly when there is no previous average', async () => {
    message.count.mockResolvedValue(0);
    message.findFirst.mockResolvedValue({ createdAt: new Date(T0.getTime() - 45 * 60_000) });
    sellerProfile.findUnique.mockResolvedValue({ id: 'sp-1', responseTimeMinutes: null, responseRate: null });
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    expect(sellerProfile.update).toHaveBeenCalledWith({
      where: { id: 'sp-1' },
      data: { responseTimeMinutes: 45, responseRate: 5 },
    });
  });

  it('applies EMA with alpha 0.3 over the previous average', async () => {
    message.count.mockResolvedValue(0);
    message.findFirst.mockResolvedValue({ createdAt: new Date(T0.getTime() - 100 * 60_000) });
    sellerProfile.findUnique.mockResolvedValue({ id: 'sp-1', responseTimeMinutes: 50, responseRate: 80 });
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    // round(0.3*100 + 0.7*50) = 65; rate = min(100, (80*19+100)/20) = 81
    expect(sellerProfile.update).toHaveBeenCalledWith({
      where: { id: 'sp-1' },
      data: { responseTimeMinutes: 65, responseRate: 81 },
    });
  });

  it('clamps samples to at least 1 minute and at most 7 days', async () => {
    message.count.mockResolvedValue(0);
    // 20 seconds ago → clamped to 1 minute
    message.findFirst.mockResolvedValue({ createdAt: new Date(T0.getTime() - 20_000) });
    sellerProfile.findUnique.mockResolvedValue({ id: 'sp-1', responseTimeMinutes: null, responseRate: null });
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    expect(sellerProfile.update.mock.calls[0][0].data.responseTimeMinutes).toBe(1);

    jest.clearAllMocks();
    message.count.mockResolvedValue(0);
    // 30 days ago → clamped to 7 days (10080 minutes)
    message.findFirst.mockResolvedValue({ createdAt: new Date(T0.getTime() - 30 * 24 * 60 * 60_000) });
    sellerProfile.findUnique.mockResolvedValue({ id: 'sp-1', responseTimeMinutes: null, responseRate: null });
    await sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0);
    expect(sellerProfile.update.mock.calls[0][0].data.responseTimeMinutes).toBe(10080);
  });

  it('never throws — a database failure is logged and swallowed', async () => {
    message.count.mockRejectedValue(new Error('db down'));
    await expect(
      sellerResponseTimeService.recordSellerFirstReply('c1', 'seller', 'seller', T0)
    ).resolves.toBeUndefined();
  });
});
