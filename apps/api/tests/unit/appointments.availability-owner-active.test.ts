import { appointmentsService } from '../../src/modules/services/appointments/appointments.service';
import { appointmentsRepository } from '../../src/modules/services/appointments/appointments.repository';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { serviceProvidersRepository } from '../../src/modules/services/service-providers/service-providers.repository';
import { prisma } from '../../src/config/prisma';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';

jest.mock('../../src/modules/services/appointments/appointments.repository');
jest.mock('../../src/modules/identity/sellers/sellers.repository');
jest.mock('../../src/modules/services/service-providers/service-providers.repository');
jest.mock('../../src/modules/services/service-requests/service-requests.repository');
jest.mock('../../src/modules/services/service-types/service-types.repository');
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: { isBlockedEitherDirection: jest.fn() },
}));
jest.mock('../../src/modules/services/service-providers/provider-scheduling', () => ({
  providerSchedulingService: {
    isDayOff: jest.fn().mockResolvedValue(false),
    countDayBookings: jest.fn().mockResolvedValue(0),
  },
}));
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({
  notificationEvents: {
    onServiceRequestCreated: jest.fn(),
    onServiceRequestStatusChanged: jest.fn(),
    onAppointmentChanged: jest.fn(),
  },
}));
jest.mock('../../src/config/prisma', () => ({
  prisma: { user: { findUnique: jest.fn() } },
}));

const providerId = 'provider-1';
const allDay = { open: '06:00', close: '23:00' };
const provider = {
  id: providerId,
  sellerProfileId: 'seller-1',
  maxAppointmentsPerDay: null,
  workingHours: { sun: allDay, mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay },
} as any;

describe('getAvailability — deactivated owner gate (batch-2 audit)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (serviceProvidersRepository.findById as jest.Mock).mockResolvedValue(provider);
    (sellersRepository.findById as jest.Mock).mockResolvedValue({
      id: 'seller-1',
      userId: 'owner-user-1',
      suspended: false,
    });
    (appointmentsRepository.findManyInRange as jest.Mock).mockResolvedValue([]);
  });

  it('hides availability when the owner user is deactivated (isActive=false)', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ isActive: false });

    await expect(appointmentsService.getAvailability(providerId, '2026-08-03')).rejects.toThrow(
      NotFoundError
    );
    expect(appointmentsRepository.findManyInRange).not.toHaveBeenCalled();
  });

  it('serves availability when the owner user is active', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ isActive: true });

    const result = await appointmentsService.getAvailability(providerId, '2026-08-03');

    expect(result.available).toBe(true);
    expect(result.freeRanges.length).toBeGreaterThan(0);
  });
});
