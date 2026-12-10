import { serviceRequestsService } from '../../src/modules/services/service-requests/service-requests.service';
import { serviceRequestsRepository } from '../../src/modules/services/service-requests/service-requests.repository';
import { serviceTypesRepository } from '../../src/modules/services/service-types/service-types.repository';
import { prisma } from '../../src/config/prisma';
import { notificationEvents } from '../../src/modules/engagement/notifications/notifications.service';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';

jest.mock('../../src/modules/services/service-requests/service-requests.repository');
jest.mock('../../src/modules/services/service-providers/service-providers.repository');
jest.mock('../../src/modules/services/service-types/service-types.repository');
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: { isBlockedEitherDirection: jest.fn().mockResolvedValue(false) },
}));
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({
  notificationEvents: {
    onServiceRequestCreated: jest.fn(),
    onServiceRequestStatusChanged: jest.fn(),
    onAppointmentChanged: jest.fn(),
  },
}));
jest.mock('../../src/config/prisma', () => ({
  prisma: { $transaction: jest.fn() },
}));

const customerId = 'customer-1';
const providerUserId = 'provider-user-1';
const requestId = 'request-1';

const buildRequest = (overrides: Partial<any> = {}) => ({
  id: requestId,
  customerId,
  status: 'IN_PROGRESS',
  quotedPrice: 100,
  agreedPrice: 100, // customer approved the quote at ACCEPTED -> IN_PROGRESS
  listing: {
    id: 'listing-1',
    title: 'Plumbing',
    provider: { id: 'provider-1', sellerProfile: { id: 'seller-profile-1', userId: providerUserId } },
    serviceType: { capabilities: { requestQuote: true } },
  },
  ...overrides,
});

describe('respondToRequest — agreedPrice is locked once agreed (batch-2 audit)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (serviceTypesRepository.findById as jest.Mock).mockResolvedValue({
      id: 'service-type-1', isActive: true, capabilities: { requestQuote: true },
    });
    (notificationEvents.onServiceRequestStatusChanged as jest.Mock).mockResolvedValue(null);
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: any) =>
      cb({ serviceRequest: { findUniqueOrThrow: jest.fn().mockResolvedValue(buildRequest({ status: 'COMPLETED' })) } })
    );
    (serviceRequestsRepository.transitionStatus as jest.Mock).mockResolvedValue({ count: 1 });
  });

  it('rejects a provider-supplied agreedPrice that differs from the customer-approved price', async () => {
    (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(buildRequest());

    await expect(
      serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED', {
        agreedPrice: 9999,
      })
    ).rejects.toThrow(BadRequestError);
    await expect(
      serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED', {
        agreedPrice: 9999,
      })
    ).rejects.toThrow(/already set and cannot be changed/);
    expect(serviceRequestsRepository.transitionStatus).not.toHaveBeenCalled();
  });

  it('completes with the customer-approved price when the provider omits agreedPrice', async () => {
    (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(buildRequest());

    await serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED');

    expect(serviceRequestsRepository.transitionStatus).toHaveBeenCalledWith(
      expect.anything(),
      requestId,
      'IN_PROGRESS',
      'COMPLETED',
      { agreedPrice: 100 }
    );
  });

  it('accepts a matching agreedPrice (idempotent retry) without error', async () => {
    (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(buildRequest());

    await serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED', {
      agreedPrice: 100,
    });

    expect(serviceRequestsRepository.transitionStatus).toHaveBeenCalledWith(
      expect.anything(),
      requestId,
      'IN_PROGRESS',
      'COMPLETED',
      { agreedPrice: 100 }
    );
  });

  it('rejects overwriting a FIXED listing price at completion', async () => {
    (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(
      buildRequest({
        quotedPrice: null,
        agreedPrice: null,
        listing: {
          id: 'listing-1',
          title: 'Plumbing',
          pricingType: 'FIXED',
          price: 250,
          provider: { id: 'provider-1', sellerProfile: { id: 'sp-1', userId: providerUserId } },
          serviceType: { capabilities: { requestQuote: false } },
        },
      })
    );

    await expect(
      serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED', {
        agreedPrice: 500,
      })
    ).rejects.toThrow(/already set and cannot be changed/);
    expect(serviceRequestsRepository.transitionStatus).not.toHaveBeenCalled();
  });

  it('still allows a first-time agreedPrice on a quote request with no approved price', async () => {
    (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(
      buildRequest({ quotedPrice: null, agreedPrice: null })
    );

    await serviceRequestsService.respondToRequest(providerUserId, requestId, 'COMPLETED', {
      agreedPrice: 175,
    });

    expect(serviceRequestsRepository.transitionStatus).toHaveBeenCalledWith(
      expect.anything(),
      requestId,
      'IN_PROGRESS',
      'COMPLETED',
      { agreedPrice: 175 }
    );
  });
});
