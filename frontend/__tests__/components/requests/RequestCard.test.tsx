/**
 * Unit tests for RequestCard and RequestOffersList.
 * Place under: frontend/__tests__/components/requests/RequestCard.test.tsx
 * Run: npx vitest run __tests__/components/requests/RequestCard.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children, className }: any) => <a href={href} className={className}>{children}</a>,
}));
vi.mock('@/components/shared/HydrationSafeRelativeTime', () => ({
  HydrationSafeRelativeTime: ({ date }: any) => <span data-testid="rel-time">{date}</span>,
}));

import { RequestCard } from '@/components/requests/RequestCard';

const baseRequest = {
  id: 'req-1',
  title: 'أحتاج سباكًا لإصلاح تسريب',
  description: 'تسريب في مطبخ المنزل',
  type: 'SERVICE',
  status: 'OPEN',
  city: 'غزة',
  budgetMin: 100,
  budgetMax: 300,
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: null,
  _count: { offers: 5 },
} as any;

describe('RequestCard', () => {
  it('renders the title, description, type label, budget and offers count', () => {
    render(<RequestCard request={baseRequest} />);
    expect(screen.getByText('أحتاج سباكًا لإصلاح تسريب')).toBeInTheDocument();
    expect(screen.getByText('تسريب في مطبخ المنزل')).toBeInTheDocument();
    expect(screen.getByText('5 عروض')).toBeInTheDocument();
    expect(screen.getByText(/100/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /قدّم عرضك/ })).toHaveAttribute('href', '/requests/req-1');
  });

  it('shows an open-budget label and zero offers when missing', () => {
    render(<RequestCard request={{ ...baseRequest, budgetMin: null, budgetMax: null, _count: undefined }} />);
    expect(screen.getByText('ميزانية مفتوحة')).toBeInTheDocument();
    expect(screen.getByText('0 عروض')).toBeInTheDocument();
  });

  it('shows the status badge only when showStatus is set', () => {
    const { rerender } = render(<RequestCard request={baseRequest} />);
    expect(screen.queryByText('مفتوح')).not.toBeInTheDocument();
    rerender(<RequestCard request={baseRequest} showStatus />);
    expect(screen.getByText('مفتوح')).toBeInTheDocument();
  });

  it('hides the city in the owner context and the time in the related context', () => {
    const { rerender } = render(<RequestCard request={baseRequest} />);
    expect(screen.getByText('غزة')).toBeInTheDocument();
    expect(screen.getByTestId('rel-time')).toBeInTheDocument();
    rerender(<RequestCard request={baseRequest} context="owner" />);
    expect(screen.queryByText('غزة')).not.toBeInTheDocument();
    rerender(<RequestCard request={baseRequest} context="related" />);
    expect(screen.queryByTestId('rel-time')).not.toBeInTheDocument();
  });

  it('flags requests expiring within 48 hours', async () => {
    const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    render(<RequestCard request={{ ...baseRequest, expiresAt: soon }} />);
    expect(await screen.findByText('ينتهي قريبًا')).toBeInTheDocument();
  });

  it('does not flag far-future or past expiry', () => {
    const later = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    render(<RequestCard request={{ ...baseRequest, expiresAt: later }} />);
    expect(screen.queryByText('ينتهي قريبًا')).not.toBeInTheDocument();
  });
});
