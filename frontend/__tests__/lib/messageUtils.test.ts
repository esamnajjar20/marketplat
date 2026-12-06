/**
 * Unit tests for message display utilities.
 * Place under: frontend/__tests__/lib/messageUtils.test.ts
 * Run: npx vitest run __tests__/lib/messageUtils.test.ts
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
  const now = new Date('2026-06-15T12:00:00Z');

  it('returns اليوم for same Gaza day', () => {
    expect(messageDayLabel('2026-06-15T01:00:00Z', now)).toBe('اليوم');
  });

  it('returns أمس for previous Gaza day', () => {
    expect(messageDayLabel('2026-06-14T20:00:00Z', now)).toBe('أمس');
  });

  it('returns a full Arabic date for older days', () => {
    const label = messageDayLabel('2026-06-10T10:00:00Z', now);
    expect(label).not.toBe('اليوم');
    expect(label).not.toBe('أمس');
    expect(label).toContain('٢٠٢٦');
  });

  it('respects the Gaza day boundary across UTC midnight', () => {
    // 2026-06-14T22:30Z = 2026-06-15 01:30 in Asia/Gaza (UTC+3) — same Gaza day as now.
    expect(messageDayLabel('2026-06-14T22:30:00Z', now)).toBe('اليوم');
  });
});

describe('sameCalendarDay', () => {
  it('is true for the same Gaza day', () => {
    expect(sameCalendarDay('2026-06-15T01:00:00Z', '2026-06-15T20:00:00Z')).toBe(true);
  });

  it('is false for different Gaza days', () => {
    expect(sameCalendarDay('2026-06-15T10:00:00Z', '2026-06-16T10:00:00Z')).toBe(false);
  });

  it('uses Gaza midnight, not UTC midnight', () => {
    // Both are 2026-06-15 in Gaza even though one is 06-14 in UTC.
    expect(sameCalendarDay('2026-06-14T22:30:00Z', '2026-06-15T10:00:00Z')).toBe(true);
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

  it('is true for the same sender within two minutes', () => {
    expect(isTightFollowUp(prev, { senderId: 'u1', createdAt: '2026-06-15T10:01:59Z' })).toBe(true);
  });

  it('is false once two minutes have passed', () => {
    expect(isTightFollowUp(prev, { senderId: 'u1', createdAt: '2026-06-15T10:02:00Z' })).toBe(false);
  });
});

describe('splitMessageBody', () => {
  it('wraps empty input as one empty text part', () => {
    expect(splitMessageBody('')).toEqual([{ type: 'text', value: '' }]);
  });

  it('keeps plain text as a single text part', () => {
    expect(splitMessageBody('مرحبا بالعالم')).toEqual([{ type: 'text', value: 'مرحبا بالعالم' }]);
  });

  it('extracts an http link with its href', () => {
    expect(splitMessageBody('شاهد https://example.com/x الآن')).toEqual([
      { type: 'text', value: 'شاهد ' },
      { type: 'link', value: 'https://example.com/x', href: 'https://example.com/x' },
      { type: 'text', value: ' الآن' },
    ]);
  });

  it('adds https:// to www links', () => {
    const parts = splitMessageBody('www.example.com');
    expect(parts).toEqual([{ type: 'link', value: 'www.example.com', href: 'https://www.example.com' }]);
  });

  it('extracts multiple links in order', () => {
    const parts = splitMessageBody('a https://a.com b http://b.com c');
    expect(parts.filter((p) => p.type === 'link').map((p) => p.href)).toEqual([
      'https://a.com',
      'http://b.com',
    ]);
  });

  it('handles a body that is only a link', () => {
    expect(splitMessageBody('https://only.link')).toEqual([
      { type: 'link', value: 'https://only.link', href: 'https://only.link' },
    ]);
  });
});

describe('message drafts', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('returns empty string when no draft exists', () => {
    expect(loadMessageDraft('c1')).toBe('');
  });

  it('saves and loads a draft per conversation', () => {
    saveMessageDraft('c1', 'مسودة أولى');
    saveMessageDraft('c2', 'مسودة ثانية');
    expect(loadMessageDraft('c1')).toBe('مسودة أولى');
    expect(loadMessageDraft('c2')).toBe('مسودة ثانية');
  });

  it('removes the draft when saved body is blank', () => {
    saveMessageDraft('c1', 'نص');
    saveMessageDraft('c1', '   ');
    expect(loadMessageDraft('c1')).toBe('');
  });

  it('clearMessageDraft removes the stored draft', () => {
    saveMessageDraft('c1', 'نص');
    clearMessageDraft('c1');
    expect(loadMessageDraft('c1')).toBe('');
  });
});
