/**
 * ListDataStatus unit tests — SLOW-NET cache/refresh notice above lists.
 * Drives the online/offline state by mocking useOnlineStatus.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ListDataStatus } from '@/components/shared/feedback/ListDataStatus';

const useOnlineStatus = vi.fn();
vi.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => useOnlineStatus(),
}));

describe('ListDataStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOnlineStatus.mockReturnValue(true);
  });

  it('renders nothing when there is no data yet', () => {
    const { container } = render(<ListDataStatus hasData={false} isFetching />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when online, has data, and nothing is fetching', () => {
    const { container } = render(<ListDataStatus hasData />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the cache notice with role=status when offline with cached data', () => {
    useOnlineStatus.mockReturnValue(false);
    render(<ListDataStatus hasData />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('عرض من الكاش');
    expect(status).toHaveAttribute('aria-atomic', 'true');
  });

  it('offline wins over the fetching state', () => {
    useOnlineStatus.mockReturnValue(false);
    render(<ListDataStatus hasData isFetching />);
    expect(screen.getByRole('status')).toHaveTextContent('عرض من الكاش');
    expect(screen.queryByText(/جاري تحديث/)).not.toBeInTheDocument();
  });

  it('shows the refreshing notice while fetching online', () => {
    render(<ListDataStatus hasData isFetching />);
    expect(screen.getByRole('status')).toHaveTextContent('جاري تحديث النتائج');
  });

  it('shows the "previous results" notice for placeholder data that is not fetching', () => {
    render(<ListDataStatus hasData isPlaceholderData isFetching={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('عرض نتائج سابقة');
  });

  it('placeholder data that IS fetching shows the regular refreshing notice', () => {
    render(<ListDataStatus hasData isPlaceholderData isFetching />);
    expect(screen.getByRole('status')).toHaveTextContent('جاري تحديث النتائج');
  });

  it('merges a custom className', () => {
    render(<ListDataStatus hasData isFetching className="mt-8" />);
    expect(screen.getByRole('status').className).toContain('mt-8');
  });
});
