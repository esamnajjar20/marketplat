/**
 * Unit tests for RequestOffersList.
 * Place under: frontend/__tests__/components/requests/RequestOffersList.test.tsx
 * Run: npx vitest run __tests__/components/requests/RequestOffersList.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/hooks/mutations/useRequestMutations', () => ({
  useAcceptRequestOffer: vi.fn(),
}));
vi.mock('@/components/requests/RequestOfferCard', () => ({
  RequestOfferCard: ({ offer, action }: any) => (
    <div data-testid={`offer-${offer.id}`} data-context={offer.context ?? ''}>
      <span>{offer.id}</span>
      {action}
    </div>
  ),
}));
vi.mock('@/components/shared/feedback/EmptyState', () => ({
  EmptyState: ({ title, description }: any) => (
    <div><h3>{title}</h3><p>{description}</p></div>
  ),
}));

import { RequestOffersList } from '@/components/requests/RequestOffersList';
import { useAcceptRequestOffer } from '@/hooks/mutations/useRequestMutations';

const mockAccept = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  (useAcceptRequestOffer as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockAccept, isPending: false });
});

const offers = [
  { id: 'o1', price: 100, status: 'PENDING' },
  { id: 'o2', price: 200, status: 'PENDING' },
] as any[];

describe('RequestOffersList', () => {
  it('explains hidden prices when competition hides other offers', () => {
    render(
      <RequestOffersList requestId="req-1" offers={[]} isOwner={false} requestStatus="OPEN" hiddenForCompetition totalOffersCount={4} />,
    );
    expect(screen.getByText('العروض (4)')).toBeInTheDocument();
    expect(screen.getByText(/أسعار العروض الأخرى مخفية/)).toBeInTheDocument();
  });

  it('shows an owner-specific empty state when there are no offers', () => {
    render(<RequestOffersList requestId="req-1" offers={[]} isOwner requestStatus="OPEN" />);
    expect(screen.getByText('لا عروض بعد')).toBeInTheDocument();
    expect(screen.getByText(/انتظر عروض البائعين/)).toBeInTheDocument();
  });

  it('invites the visitor to be first when not the owner', () => {
    render(<RequestOffersList requestId="req-1" offers={[]} isOwner={false} requestStatus="OPEN" />);
    expect(screen.getByText(/كن أول من يقدّم عرضًا/)).toBeInTheDocument();
  });

  it('renders one card per offer', () => {
    render(<RequestOffersList requestId="req-1" offers={offers} isOwner={false} requestStatus="OPEN" />);
    expect(screen.getByTestId('offer-o1')).toBeInTheDocument();
    expect(screen.getByTestId('offer-o2')).toBeInTheDocument();
    expect(screen.getByText('العروض (2)')).toBeInTheDocument();
  });

  it('lets the owner accept a pending offer on an open request', async () => {
    const user = setupUser();
    render(<RequestOffersList requestId="req-1" offers={offers} isOwner requestStatus="OPEN" />);
    const buttons = screen.getAllByRole('button', { name: /قبول العرض/ });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    expect(mockAccept).toHaveBeenCalledWith({ id: 'req-1', offerId: 'o1' });
  });

  it('hides the accept action for non-owners and for closed requests', () => {
    const { rerender } = render(
      <RequestOffersList requestId="req-1" offers={offers} isOwner={false} requestStatus="OPEN" />,
    );
    expect(screen.queryByRole('button', { name: /قبول العرض/ })).not.toBeInTheDocument();
    rerender(<RequestOffersList requestId="req-1" offers={offers} isOwner requestStatus={'CLOSED' as never} />);
    expect(screen.queryByRole('button', { name: /قبول العرض/ })).not.toBeInTheDocument();
  });

  it('does not offer accept for an already accepted offer', () => {
    const decided = [{ id: 'o1', price: 100, status: 'ACCEPTED' }] as any[];
    render(<RequestOffersList requestId="req-1" offers={decided} isOwner requestStatus="OPEN" />);
    expect(screen.queryByRole('button', { name: /قبول العرض/ })).not.toBeInTheDocument();
  });
});
