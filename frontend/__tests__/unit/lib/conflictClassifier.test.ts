/**
 * __tests__/unit/lib/conflictClassifier.test.ts
 * Pure HTTP-conflict classification: status mapping, Arabic defaults,
 * terminal flags and primary actions.
 */
import { describe, it, expect } from 'vitest';
import { classifyHttpConflict } from '@/lib/conflictClassifier';

describe('classifyHttpConflict status mapping', () => {
  it.each([
    [0, 'network'],
    [undefined, 'network'],
    [null, 'network'],
  ] as const)('treats %s as a network failure', (status, kind) => {
    const info = classifyHttpConflict(status as number);
    expect(info.kind).toBe(kind);
    expect(info.status).toBe(0);
    expect(info.primaryAction).toBe('retry');
    expect(info.isTerminal).toBe(false);
  });

  it('treats NaN as a network failure (kind only; status stays NaN)', () => {
    expect(classifyHttpConflict(NaN).kind).toBe('network');
  });

  it('classifies 412 as a terminal version conflict requiring edit', () => {
    const info = classifyHttpConflict(412);
    expect(info).toMatchObject({ kind: 'version_conflict', isTerminal: true, primaryAction: 'edit' });
  });

  it('classifies plain 409 as other_client', () => {
    expect(classifyHttpConflict(409).kind).toBe('other_client');
    expect(classifyHttpConflict(409).isTerminal).toBe(true);
  });

  it.each([
    'Item is currently being updated',
    'update already in progress',
    'try again in a moment',
    'Please try again shortly',
    'العنصر قيد التحديث حاليًا',
    'الطلب قيد المعالجة',
    'حاول مرة أخرى بعد قليل',
    'جارٍ تحديث العنصر',
    'جاري معالجة الطلب',
  ])('classifies 409 + "%s" as a temporary conflict', (message) => {
    const info = classifyHttpConflict(409, message);
    expect(info.kind).toBe('temporary_conflict');
    expect(info.primaryAction).toBe('retry');
    expect(info.isTerminal).toBe(true);
  });

  it.each([
    [422, 'validation', 'edit'],
    [403, 'forbidden', 'none'],
    [404, 'not_found', 'discard'],
    [410, 'gone', 'discard'],
    [429, 'rate_limited', 'retry'],
    [418, 'other_client', 'edit'],
    [500, 'server', 'retry'],
    [503, 'server', 'retry'],
  ] as const)('maps %i to %s with primary action %s', (status, kind, action) => {
    const info = classifyHttpConflict(status);
    expect(info.kind).toBe(kind);
    expect(info.primaryAction).toBe(action);
  });

  it('treats negative and odd non-http numbers as network', () => {
    expect(classifyHttpConflict(-1).kind).toBe('network');
    expect(classifyHttpConflict(200).kind).toBe('network');
  });
});

describe('classifyHttpConflict messages', () => {
  it('uses the Arabic default when no message is given', () => {
    expect(classifyHttpConflict(404).message).toBe('العنصر لم يعد موجودًا');
    expect(classifyHttpConflict(0).message).toBe('لا يوجد اتصال');
    expect(classifyHttpConflict(500).message).toBe('خطأ في السيرفر — أعد المحاولة لاحقًا');
  });

  it('keeps a caller-supplied message and trims it', () => {
    expect(classifyHttpConflict(404, '  رسالة مخصصة  ').message).toBe('رسالة مخصصة');
  });

  it('falls back to the default for blank messages', () => {
    expect(classifyHttpConflict(404, '   ').message).toBe('العنصر لم يعد موجودًا');
  });

  it('every kind has a non-empty default message', () => {
    for (const status of [0, 412, 409, 422, 403, 404, 410, 429, 500]) {
      expect(classifyHttpConflict(status).message.length).toBeGreaterThan(0);
    }
  });
});
