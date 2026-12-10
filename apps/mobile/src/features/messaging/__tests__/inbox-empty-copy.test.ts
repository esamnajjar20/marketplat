import { describe, expect, it } from 'vitest';
import { getInboxEmptyCopy } from '../inbox-empty-copy';

describe('inbox empty state', () => {
  it('explains the minimum search length even with filters on', () => {
    expect(getInboxEmptyCopy('أب', 'archived', true).title).toContain('ثلاثة أحرف');
  });

  it('distinguishes no matching results from an unfiltered inbox', () => {
    expect(getInboxEmptyCopy('منتج', 'all', false).title).toContain('مطابقة');
    expect(getInboxEmptyCopy('', 'all', true).title).toContain('مطابقة');
    expect(getInboxEmptyCopy('', 'all', false).title).toBe('لا توجد محادثات');
  });

  it('explains which conversation filter is empty', () => {
    expect(getInboxEmptyCopy('', 'archived', false).title).toContain('الأرشيف');
    expect(getInboxEmptyCopy('', 'unread', false).title).toContain('غير مقروءة');
  });
});
