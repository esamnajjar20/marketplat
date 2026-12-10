/**
 * __tests__/components/StoryViewer.test.tsx
 * Regression tests for the stories viewer (RTL arrows, viewer button, timer, delete).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { StoryViewer } from '@/components/stories/StoryViewer';
import type { StoryGroup, StoryItem } from '@/api/stories.api';

const removeMutateAsync = vi.fn();
vi.mock('@/hooks/mutations/useStoryMutations', () => ({
  useViewStory: () => ({ mutate: vi.fn() }),
  useDeleteStory: () => ({ mutateAsync: removeMutateAsync, isPending: false }),
}));
vi.mock('@/hooks/queries/useStories', () => ({
  useStoryViewers: () => ({ data: [] }),
}));
vi.mock('@/components/shared/ui/SafeImage', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  SafeImage: ({ alt }: { alt?: string }) => <span data-testid="img">{alt}</span>,
}));

function story(id: string, isOwner: boolean, text: string): StoryItem {
  return {
    id, userId: 'u1', user: { id: 'u1', name: 'سارة', avatarUrl: null }, mediaUrl: null, text,
    background: null, visibility: 'PUBLIC', createdAt: '2026-12-09T10:00:00Z',
    expiresAt: '2026-12-10T10:00:00Z', viewCount: 0, viewed: true, isOwner,
  };
}
function group(isOwner: boolean, n = 3): StoryGroup {
  return {
    user: { id: 'u1', name: 'سارة', avatarUrl: null },
    stories: Array.from({ length: n }, (_, i) => story(`s${i + 1}`, isOwner, `نص ${i + 1}`)),
    hasUnseen: false, latestCreatedAt: '2026-12-09T10:00:00Z',
  };
}

describe('StoryViewer', () => {
  beforeEach(() => { vi.useFakeTimers(); removeMutateAsync.mockReset(); removeMutateAsync.mockResolvedValue(undefined); });
  afterEach(() => { vi.useRealTimers(); });

  it('hides the viewers button for non-owners so the timer cannot be paused invisibly', () => {
    const onClose = vi.fn();
    render(<StoryViewer group={group(false, 2)} onClose={onClose} />);
    expect(screen.queryByLabelText('المشاهدون')).toBeNull();
    act(() => { vi.advanceTimersByTime(5100); });
    expect(screen.getByText('نص 2')).toBeTruthy();
  });

  it('shows the viewers button to the owner', () => {
    render(<StoryViewer group={group(true, 1)} onClose={vi.fn()} />);
    expect(screen.getByLabelText('المشاهدون')).toBeTruthy();
  });

  it('next/previous buttons have labels and move in the right direction', () => {
    render(<StoryViewer group={group(false)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('القصة التالية'));
    expect(screen.getByText('نص 2')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('القصة السابقة'));
    expect(screen.getByText('نص 1')).toBeTruthy();
  });

  it('closes after the last story timer', () => {
    const onClose = vi.fn();
    render(<StoryViewer group={group(false, 1)} onClose={onClose} />);
    act(() => { vi.advanceTimersByTime(5100); });
    expect(onClose).toHaveBeenCalled();
  });

  it('a deleted story is not shown again when navigating back', async () => {
    vi.useRealTimers();
    render(<StoryViewer group={group(true, 3)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('القصة التالية')); // on story 2
    fireEvent.click(screen.getByLabelText('حذف القصة'));
    await act(async () => { fireEvent.click(screen.getByText('حذف')); });
    expect(removeMutateAsync).toHaveBeenCalledWith('s2');
    expect(screen.getByText('نص 3')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('القصة السابقة'));
    expect(screen.getByText('نص 1')).toBeTruthy();
    expect(screen.queryByText('نص 2')).toBeNull();
  });

  it('deleting the only story closes the viewer', async () => {
    vi.useRealTimers();
    const onClose = vi.fn();
    render(<StoryViewer group={group(true, 1)} onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('حذف القصة'));
    await act(async () => { fireEvent.click(screen.getByText('حذف')); });
    expect(onClose).toHaveBeenCalled();
  });
});
