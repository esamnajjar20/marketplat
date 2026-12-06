/**
 * Unit tests for RequestsPageShell and RequestListSkeleton.
 * Place under: frontend/__tests__/components/requests/RequestsPageShell.test.tsx
 * Run: npx vitest run __tests__/components/requests/RequestsPageShell.test.tsx
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/components/requests/RequestsPageClient', () => ({
  RequestsPageClient: ({ params }: any) => <div data-testid="client" data-sort={params.sort} />,
}));

import { RequestsPageShell } from '@/components/requests/RequestsPageShell';
import { RequestListSkeleton } from '@/components/requests/RequestListSkeleton';

describe('RequestsPageShell', () => {
  it('forwards the parsed params to the client island', () => {
    render(<RequestsPageShell params={{ page: 1, limit: 20, sort: 'newest' }} />);
    expect(screen.getByTestId('client')).toHaveAttribute('data-sort', 'newest');
  });
});

describe('RequestListSkeleton', () => {
  it('renders six placeholders by default and is aria-hidden', () => {
    const { container } = render(<RequestListSkeleton />);
    const list = container.querySelector('ul')!;
    expect(list).toHaveAttribute('aria-hidden', 'true');
    expect(list.children).toHaveLength(6);
  });

  it('honors a custom count', () => {
    const { container } = render(<RequestListSkeleton count={4} />);
    expect(container.querySelector('ul')!.children).toHaveLength(4);
  });
});
