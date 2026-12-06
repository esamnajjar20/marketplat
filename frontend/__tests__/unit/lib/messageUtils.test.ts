/**
 * __tests__/unit/lib/messageUtils.test.ts
 * Chat display helpers: day separators (Asia/Gaza), follow-up grouping,
 * safe link splitting and session draft storage.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  messageDayLabel,
  sameCalendarDay,
  isTightFollowUp,
  splitMessageBody,
  loadMessageDraft,
  saveMessageDraft,
  clearMessageDraft,
} from '@/lib/messageUtils';

describe('messageDayLabel', () => {
  const now = new Date('2026-06-15T12:00:00+03:00');

  it('labels today and yesterday in Arabic', () => {
    expect(messageDayLabel('2026-06-15T08:00:00+03:00', now)).toBe('اليوم');
    expect(messageDayLabel('2026-06-14T23:30:00+03:00', now)).toBe('أمس');
  });

  it('respects the Asia/Gaza day boundary, not UTC', () => {
    // 23:30 GMT+3 on June 14 is the same Gaza day even though UTC shows June 14 20:30.
    expect(messageDayLabel('2026-06-14T23:59:00+03:00', new Date('2026-06-15T00:30:00+03:00'))).toBe('أمس');
    // 01:00 UTC on June 15 is 04:00 Gaza on June 15 — still "today" against Gaza noon.
    expect(messageDayLabel('2026-06-15T01:00:00+00:00', now)).toBe('اليوم');
  });

  it('falls back to a full Arabic date for older days', () => {
    const label = messageDayLabel('2026-06-10T10:00:00+03:00', now);
    expect(label).not.toBe('اليوم');
    expect(label).not.toBe('أمس');
    expect(label).toContain('٢٠٢٦'); // Arabic-Indic digits from ar-PS
  });
});

describe('sameCalendarDay', () => {
  it('compares by Gaza calendar day', () => {
    expect(sameCalendarDay('2026-06-15T23:00:00+03:00', '2026-06-15T01:00:00+03:00')).toBe(true);
    expect(sameCalendarDay('2026-06-15T23:30:00+03:00', '2026-06-16T00:30:00+03:00')).toBe(false);
  });
});

describe('isTightFollowUp', () => {
  const prev = { senderId: 'u1', createdAt: '2026-06-15T10:00:00Z' };

  it('is false without a previous message', () => {
    expect(isTightFollowUp(null, { senderId: 'u1', createdAt: '2026-06-15T10:00:30Z' })).toBe(false);
    expect(isTightFollowUp(undefined, { senderId: 'u1', createdAt: '2026-06-15T10:00:30Z' })).toBe(false);
  });

  it('is false for a different sender', () => {
    expect(isTightFollowUp(prev, { senderId: 'u2', createdAt: '2026-06-15T10:00:30Z' })).toBe(false);
  });

  it('is true within two minutes and false beyond', () => {
    expect(isTightFollowUp(prev, { senderId: 'u1', createdAt: '2026-06-15T10:01:59Z' })).toBe(true);
    expect(isTightFollowUp(prev, { senderId: 'u1', createdAt: '2026-06-15T10:02:00Z' })).toBe(false);
    expect(isTightFollowUp(prev, { senderId: 'u1', createdAt: '2026-06-15T10:05:00Z' })).toBe(false);
  });
});

describe('splitMessageBody', () => {
  it('returns a single empty text part for empty input', () => {
    expect(splitMessageBody('')).toEqual([{ type: 'text', value: '' }]);
  });

  it('keeps plain text as one part', () => {
    expect(splitMessageBody('مرحبا بالعالم')).toEqual([{ type: 'text', value: 'مرحبا بالعالم' }]);
  });

  it('splits http links with their href', () => {
    expect(splitMessageBody('شوف http://example.com/x هنا')).toEqual([
      { type: 'text', value: 'شوف ' },
      { type: 'link', value: 'http://example.com/x', href: 'http://example.com/x' },
      { type: 'text', value: ' هنا' },
    ]);
  });

  it('upgrades www. links to https hrefs', () => {
    expect(splitMessageBody('www.example.com')).toEqual([
      { type: 'link', value: 'www.example.com', href: 'https://www.example.com' },
    ]);
  });

  it('handles multiple links and adjacent punctuation-free text', () => {
    const parts = splitMessageBody('https://a.com https://b.com');
    expect(parts).toEqual([
      { type: 'link', value: 'https://a.com', href: 'https://a.com' },
      { type: 'text', value: ' ' },
      { type: 'link', value: 'https://b.com', href: 'https://b.com' },
    ]);
  });
});

describe('message drafts', () => {
  beforeEach(() => sessionStorage.clear());

  it('saves, loads and clears a draft per conversation', () => {
    saveMessageDraft('c1', 'مسودة أولى');
    saveMessageDraft('c2', 'مسودة ثانية');
    expect(loadMessageDraft('c1')).toBe('مسودة أولى');
    expect(loadMessageDraft('c2')).toBe('مسودة ثانية');
    clearMessageDraft('c1');
    expect(loadMessageDraft('c1')).toBe('');
    expect(loadMessageDraft('c2')).toBe('مسودة ثانية');
  });

  it('returns an empty string when no draft exists', () => {
    expect(loadMessageDraft('nope')).toBe('');
  });

  it('saving blank text removes the draft', () => {
    saveMessageDraft('c1', 'شيء ما');
    saveMessageDraft('c1', '   ');
    expect(loadMessageDraft('c1')).toBe('');
  });
});
