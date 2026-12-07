import { ReportReason, ReportStatus, ReportTargetType } from '@prisma/client';
import {
  createReportSchema, createTargetReportSchema, updateReportStatusSchema, getReportsSchema,
  reportIdSchema, bulkUpdateReportStatusSchema, getMyReportsSchema,
} from '../../src/modules/trust/reports/reports.validation';

type S = { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: { issues: Array<{ message: string }> } } };
const ok = (s: S, v: unknown) => s.safeParse(v).success;
const reason = Object.values(ReportReason)[0];
const status = Object.values(ReportStatus)[0];

describe('createReportSchema', () => {
  it('accepts a valid reason and optional notes', () => {
    expect(ok(createReportSchema, { params: { adId: 'a' }, body: { reason, notes: 'x' } })).toBe(true);
  });
  it('rejects an invalid reason, long notes and an empty ad id', () => {
    expect(ok(createReportSchema, { params: { adId: 'a' }, body: { reason: 'NOPE' } })).toBe(false);
    expect(ok(createReportSchema, { params: { adId: 'a' }, body: { reason, notes: 'x'.repeat(501) } })).toBe(false);
    expect(ok(createReportSchema, { params: { adId: '' }, body: { reason } })).toBe(false);
  });
});

describe('createTargetReportSchema', () => {
  it.each([
    ['users', 'USER'], ['stores', 'STORE'], ['products', 'PRODUCT'], ['services', 'SERVICE_LISTING'],
  ])('maps %s to %s', (input, expected) => {
    const r = createTargetReportSchema.safeParse({ params: { targetType: input, targetId: 't' }, body: { reason } });
    expect(r.success).toBe(true);
    expect((r.data as { params: { targetType: string } }).params.targetType).toBe(expected);
  });
  it('rejects unknown targets and empty ids', () => {
    expect(ok(createTargetReportSchema, { params: { targetType: 'ads', targetId: 't' }, body: { reason } })).toBe(false);
    expect(ok(createTargetReportSchema, { params: { targetType: 'users', targetId: '' }, body: { reason } })).toBe(false);
    expect(ok(createTargetReportSchema, { params: { targetType: 'users', targetId: 't' }, body: { reason: 'X' } })).toBe(false);
  });
});

describe('status and id schemas', () => {
  it('updateReportStatusSchema', () => {
    expect(ok(updateReportStatusSchema, { params: { id: 'r' }, body: { status } })).toBe(true);
    expect(ok(updateReportStatusSchema, { params: { id: 'r' }, body: { status: 'X' } })).toBe(false);
  });
  it('reportIdSchema', () => {
    expect(ok(reportIdSchema, { params: { id: 'r' } })).toBe(true);
    expect(ok(reportIdSchema, { params: { id: '' } })).toBe(false);
  });
  it('bulkUpdateReportStatusSchema needs 1 to 100 ids and a valid status', () => {
    expect(ok(bulkUpdateReportStatusSchema, { body: { reportIds: ['a'], status } })).toBe(true);
    expect(ok(bulkUpdateReportStatusSchema, { body: { reportIds: [], status } })).toBe(false);
    expect(ok(bulkUpdateReportStatusSchema, { body: { reportIds: Array(101).fill('a'), status } })).toBe(false);
    expect(ok(bulkUpdateReportStatusSchema, { body: { reportIds: ['a'], status: 'X' } })).toBe(false);
  });
});

describe('list queries', () => {
  it('getReportsSchema parses numeric strings and filters', () => {
    const r = getReportsSchema.safeParse({ query: { page: '2', limit: '50', status, targetType: Object.values(ReportTargetType)[0] } });
    expect(r.success).toBe(true);
    expect((r.data as { query: { page: number; limit: number } }).query).toMatchObject({ page: 2, limit: 50 });
    expect(ok(getReportsSchema, { query: {} })).toBe(true);
  });
  it('getReportsSchema rejects non-numeric and out-of-range values', () => {
    expect(ok(getReportsSchema, { query: { page: 'abc' } })).toBe(false);
    expect(ok(getReportsSchema, { query: { page: '0' } })).toBe(false);
    expect(ok(getReportsSchema, { query: { page: '1001' } })).toBe(false);
    expect(ok(getReportsSchema, { query: { limit: '101' } })).toBe(false);
    expect(ok(getReportsSchema, { query: { status: 'X' } })).toBe(false);
  });
  it('getMyReportsSchema mirrors the paging rules', () => {
    expect(ok(getMyReportsSchema, { query: { page: '3', limit: '10' } })).toBe(true);
    expect(ok(getMyReportsSchema, { query: { page: '-1' } })).toBe(false);
    expect(ok(getMyReportsSchema, { query: { limit: '0' } })).toBe(false);
  });
});
