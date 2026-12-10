import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import StoriesPage from '@/app/(protected)/stories/page';
import { useStoryFeed } from '@/hooks/queries/useStories';

vi.mock('@/hooks/queries/useStories', () => ({ useStoryFeed: vi.fn() }));

it('keeps previously loaded stories and offers a retry if updating them fails', () => {
  const refetch = vi.fn();
  vi.mocked(useStoryFeed).mockReturnValue({
    data: [{ user: { id: 'u1', name: 'أحمد', avatarUrl: null }, stories: [], hasUnseen: false }],
    isError: true,
    isFetching: false,
    refetch,
  } as unknown as ReturnType<typeof useStoryFeed>);
  render(<StoriesPage />);
  expect(screen.getByRole('button', { name: /عرض قصص أحمد/ })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('تُعرض آخر القصص المحمّلة');
  fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
  expect(refetch).toHaveBeenCalledOnce();
});
