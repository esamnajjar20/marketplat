/**
 * Unit tests for HTTP conflict classification.
 * Place under: frontend/__tests__/lib/conflictClassifier.test.ts
 * Run: npx vitest run __tests__/lib/conflictClassifier.test.ts
 */

import { describe, it, expect } from 'vitest';
import { classifyHttpConflict } from '@/lib/conflictClassifier';

describe('classifyHttpConflict kinds', () => {
  it('treats missing status as a network conflict', () => {
    expect(classifyHttpConflict(undefined).kind).toBe('network');
    expect(classifyHttpConflict(null).kind).toBe('network');
    expect(classifyHttpConflict(0).kind).toBe('network');
  });

  it('maps 412 to version_conflict', () => {
    expect(classifyHttpConflict(412).kind).toBe('version_conflict');
  });

  it('maps plain 409 to other_client', () => {
    expect(classifyHttpConflict(409, 'some other conflict').kind).toBe('other_client');
  });

  it('maps 409 with an in-progress message to temporary_conflict', () => {
    expect(classifyHttpConflict(409, 'currently being updated').kind).toBe('temporary_conflict');
    expect(classifyHttpConflict(409, 'try again in a moment').kind).toBe('temporary_conflict');
    expect(classifyHttpConflict(409, 'العنصر قيد التحديث').kind).toBe('temporary_conflict');
    expect(classifyHttpConflict(409, 'حاول مرة أخرى بعد قليل').kind).toBe('temporary_conflict');
  });

  it('maps 422/403/404/410/429 to their kinds', () => {
    expect(classifyHttpConflict(422).kind).toBe('validation');
    expect(classifyHttpConflict(403).kind).toBe('forbidden');
    expect(classifyHttpConflict(404).kind).toBe('not_found');
    expect(classifyHttpConflict(410).kind).toBe('gone');
    expect(classifyHttpConflict(429).kind).toBe('rate_limited');
  });

  it('maps other 4xx to other_client and 5xx to server', () => {
    expect(classifyHttpConflict(418).kind).toBe('other_client');
    expect(classifyHttpConflict(500).kind).toBe('server');
    expect(classifyHttpConflict(503).kind).toBe('server');
  });
});

describe('classifyHttpConflict result shape', () => {
  it('keeps a provided message and falls back to an Arabic default', () => {
    expect(classifyHttpConflict(404, 'custom note').message).toBe('custom note');
    const def = classifyHttpConflict(404);
    expect(def.message).toBe('العنصر لم يعد موجودًا');
  });

  it('marks terminal kinds', () => {
    expect(classifyHttpConflict(412).isTerminal).toBe(true);
    expect(classifyHttpConflict(404).isTerminal).toBe(true);
    expect(classifyHttpConflict(410).isTerminal).toBe(true);
    expect(classifyHttpConflict(409, 'x').isTerminal).toBe(true);
  });

  it('marks retryable kinds as non-terminal', () => {
    expect(classifyHttpConflict(500).isTerminal).toBe(false);
    expect(classifyHttpConflict(429).isTerminal).toBe(false);
    expect(classifyHttpConflict(undefined).isTerminal).toBe(false);
  });

  it('picks the right primary action per kind', () => {
    expect(classifyHttpConflict(422).primaryAction).toBe('edit');
    expect(classifyHttpConflict(412).primaryAction).toBe('edit');
    expect(classifyHttpConflict(403).primaryAction).toBe('none');
    expect(classifyHttpConflict(404).primaryAction).toBe('discard');
    expect(classifyHttpConflict(410).primaryAction).toBe('discard');
    expect(classifyHttpConflict(500).primaryAction).toBe('retry');
    expect(classifyHttpConflict(429).primaryAction).toBe('retry');
    expect(classifyHttpConflict(409, 'currently being updated').primaryAction).toBe('retry');
    expect(classifyHttpConflict(undefined).primaryAction).toBe('retry');
  });

  it('echoes the numeric status, defaulting to 0', () => {
    expect(classifyHttpConflict(409, 'x').status).toBe(409);
    expect(classifyHttpConflict(undefined).status).toBe(0);
  });
});
