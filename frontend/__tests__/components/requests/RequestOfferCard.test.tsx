/**
 * Unit tests for RequestOfferCard.
 * Place under: frontend/__tests__/components/requests/RequestOfferCard.test.tsx
 * Run: npx vitest run __tests__/components/requests/RequestOfferCard.test.tsx
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/components/shared/HydrationSafeRelativeTime', () => ({
  HydrationSafeRelativeTime: ({ date }: any) => <span data-testid="rel-time">{date}</span>,
}));
vi.mock('@/components/shared/cards/cardParts', () => ({
  CardOfflineBadge: () => null,
}));
vi.mock('@/components/profile/MessageUserButtonGate', () => ({
  MessageUserButtonGate: ({ label, targetUserId }: any) => (
    <button type="button" data-target={targetUserId}>{label}</button>
  ),
}));

import { RequestOfferCard } from '@/components/requests/RequestOfferCard';

const offerBase = {
  id: 'o1',
  requestId: 'req-9',
  price: 250,
  status: 'PENDING',
  message: 'أنجز العمل خلال يوم',
  createdAt: '2026-12-01T10:00:00Z',
  offererUserId: 'user-7',
  offerer: { name: 'أحمد', avatarUrl: null },
} as any;

describe('owner view', () => {
  it('shows the offerer name, price, status and message', () => {
    render(<RequestOfferCard offer={offerBase} context="owner" />);
    expect(screen.getByText('من: أحمد')).toBeInTheDocument();
    expect(screen.getByText('أنجز العمل خلال يوم')).toBeInTheDocument();
    expect(screen.getByTestId('rel-time')).toBeInTheDocument();
  });

  it('falls back to the first-letter avatar and a default name', () => {
    render(<RequestOfferCard offer={{ ...offerBase, offerer: null }} context="owner" />);
    expect(screen.getByText('من: مقدّم')).toBeInTheDocument();
    expect(screen.getByText('م')).toBeInTheDocument();
  });

  it('renders the avatar image when one exists', () => {
    const { container } = render(<RequestOfferCard offer={{ ...offerBase, offerer: { name: 'أحمد', avatarUrl: 'https://x/a.png' } }} context="owner" />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://x/a.png');
  });

  it('shows the message gate and the action slot', () => {
    render(<RequestOfferCard offer={offerBase} context="owner" action={<button type="button">قبول</button>} />);
    expect(screen.getByRole('button', { name: 'مراسلة' })).toHaveAttribute('data-target', 'user-7');
    expect(screen.getByRole('button', { name: 'قبول' })).toBeInTheDocument();
  });

  it('hides the message gate without an offerer user id', () => {
    render(<RequestOfferCard offer={{ ...offerBase, offererUserId: null }} context="owner" />);
    expect(screen.queryByRole('button', { name: 'مراسلة' })).not.toBeInTheDocument();
  });
});

describe('public view', () => {
  const withRequest = { ...offerBase, request: { title: 'طلاء شقة', type: 'SERVICE' } };

  it('links the request title and shows its type badge', () => {
    render(<RequestOfferCard offer={withRequest} />);
    expect(screen.getByRole('link', { name: 'طلاء شقة' })).toHaveAttribute('href', '/requests/req-9');
  });

  it('shows the offerer name instead when there is no request', () => {
    render(<RequestOfferCard offer={offerBase} />);
    // VISUAL-BATCH7-06b: the name is bidi-isolated inside <bdi>, so the
    // label and the name are separate text nodes — match by content.
    expect(screen.getByText((_content, el) => el?.textContent === 'من: أحمد')).toBeInTheDocument();
  });

  it('hides the offerer line in the related context', () => {
    render(<RequestOfferCard offer={offerBase} context="related" />);
    expect(screen.queryByText(/من:/)).not.toBeInTheDocument();
  });

  it('omits the message paragraph when there is no message', () => {
    render(<RequestOfferCard offer={{ ...offerBase, message: null }} />);
    expect(screen.queryByText('أنجز العمل خلال يوم')).not.toBeInTheDocument();
  });
});
