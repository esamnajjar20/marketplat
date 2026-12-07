import {
  adminGetSellersSchema, createSellerProfileSchema, updateSellerProfileSchema, sellerIdSchema,
  createRatingSchema, getSellerRatingsSchema, verifySellerSchema, suspendSellerSchema,
  bulkVerifySellersSchema, bulkSuspendSellersSchema,
} from '../../src/modules/identity/sellers/sellers.validation';

type S = { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ message: string }> } } };
const ok = (s: S, v: unknown) => s.safeParse(v).success;
const msgs = (s: S, v: unknown) => (s.safeParse(v).error?.issues ?? []).map((i) => i.message);
const params = { id: 'sp1' };

describe('adminGetSellersSchema', () => {
  it('accepts an empty query and typical filters', () => {
    expect(ok(adminGetSellersSchema, { query: {} })).toBe(true);
    expect(ok(adminGetSellersSchema, { query: { page: '2', limit: '50', q: ' shop ', suspended: 'true' } })).toBe(true);
  });
  it('rejects out-of-range paging and empty search', () => {
    expect(ok(adminGetSellersSchema, { query: { limit: '101' } })).toBe(false);
    expect(ok(adminGetSellersSchema, { query: { page: '0' } })).toBe(false);
    expect(ok(adminGetSellersSchema, { query: { q: '   ' } })).toBe(false);
  });
});

describe('createSellerProfileSchema', () => {
  it('requires agreeing to the seller terms', () => {
    expect(ok(createSellerProfileSchema, { body: { agreedToSellerTerms: true } })).toBe(true);
    expect(ok(createSellerProfileSchema, { body: { agreedToSellerTerms: false } })).toBe(false);
    expect(ok(createSellerProfileSchema, { body: {} })).toBe(false);
  });
  it('validates name, bio and avatar', () => {
    const t = { agreedToSellerTerms: true };
    expect(msgs(createSellerProfileSchema, { body: { ...t, displayName: 'a' } })).toContain('Display name must be at least 2 characters');
    expect(msgs(createSellerProfileSchema, { body: { ...t, bio: 'x'.repeat(301) } })).toContain('Bio must be at most 300 characters');
    expect(msgs(createSellerProfileSchema, { body: { ...t, avatarUrl: 'nope' } })).toContain('avatarUrl must be a valid URL');
    expect(ok(createSellerProfileSchema, { body: { ...t, displayName: 'Ali', bio: 'hi', avatarUrl: 'https://x.test/a.png' } })).toBe(true);
  });
});

describe('updateSellerProfileSchema', () => {
  it('needs at least one field', () => {
    expect(msgs(updateSellerProfileSchema, { body: {} })).toContain('At least one field is required');
    expect(ok(updateSellerProfileSchema, { body: { displayName: 'Ali' } })).toBe(true);
  });
  it('allows clearing bio, avatar and payment methods with null', () => {
    expect(ok(updateSellerProfileSchema, { body: { bio: null } })).toBe(true);
    expect(ok(updateSellerProfileSchema, { body: { avatarUrl: null } })).toBe(true);
    expect(ok(updateSellerProfileSchema, { body: { paymentMethods: null } })).toBe(true);
  });
  it('rejects bad values', () => {
    expect(ok(updateSellerProfileSchema, { body: { displayName: ' a ' } })).toBe(false);
    expect(ok(updateSellerProfileSchema, { body: { bio: 'x'.repeat(301) } })).toBe(false);
    expect(ok(updateSellerProfileSchema, { body: { avatarUrl: 'nope' } })).toBe(false);
    expect(ok(updateSellerProfileSchema, { body: { paymentMethods: Array(21).fill({}) } })).toBe(false);
  });
});

describe('id, rating and listing schemas', () => {
  it('sellerIdSchema requires an id', () => {
    expect(ok(sellerIdSchema, { params })).toBe(true);
    expect(msgs(sellerIdSchema, { params: { id: '' } })).toContain('Seller profile ID is required');
  });
  it('createRatingSchema coerces and bounds the score', () => {
    expect(ok(createRatingSchema, { params, body: { score: '5' } })).toBe(true);
    expect(ok(createRatingSchema, { params, body: { score: 0 } })).toBe(false);
    expect(ok(createRatingSchema, { params, body: { score: 6 } })).toBe(false);
    expect(ok(createRatingSchema, { params, body: { score: 2.5 } })).toBe(false);
    expect(msgs(createRatingSchema, { params, body: { score: 3, comment: 'x'.repeat(501) } })).toContain('Comment must be at most 500 characters');
  });
  it('getSellerRatingsSchema bounds paging', () => {
    expect(ok(getSellerRatingsSchema, { params, query: { page: '1', limit: '100' } })).toBe(true);
    expect(ok(getSellerRatingsSchema, { params, query: { page: '1001' } })).toBe(false);
    expect(ok(getSellerRatingsSchema, { params, query: { limit: '101' } })).toBe(false);
  });
});

describe('verify / suspend', () => {
  it('verifySellerSchema needs a boolean', () => {
    expect(ok(verifySellerSchema, { params, body: { verified: true } })).toBe(true);
    expect(ok(verifySellerSchema, { params, body: { verified: 'yes' } })).toBe(false);
  });
  it('suspending needs a reason; lifting does not', () => {
    expect(msgs(suspendSellerSchema, { params, body: { suspended: true } })).toContain('Reason is required when suspending a seller');
    expect(ok(suspendSellerSchema, { params, body: { suspended: true, reason: 'spam' } })).toBe(true);
    expect(ok(suspendSellerSchema, { params, body: { suspended: false } })).toBe(true);
    expect(ok(suspendSellerSchema, { params, body: { suspended: true, reason: 'x' } })).toBe(false);
  });
  it('bulk verify needs 1 to 100 ids', () => {
    expect(ok(bulkVerifySellersSchema, { body: { sellerProfileIds: ['a'], verified: true } })).toBe(true);
    expect(msgs(bulkVerifySellersSchema, { body: { sellerProfileIds: [], verified: true } })).toContain('At least one id is required');
    expect(ok(bulkVerifySellersSchema, { body: { sellerProfileIds: Array(101).fill('a'), verified: true } })).toBe(false);
  });
  it('bulk suspend needs a reason when suspending', () => {
    expect(msgs(bulkSuspendSellersSchema, { body: { sellerProfileIds: ['a'], suspended: true } })).toContain('Reason is required when suspending sellers');
    expect(ok(bulkSuspendSellersSchema, { body: { sellerProfileIds: ['a'], suspended: true, reason: 'abuse' } })).toBe(true);
    expect(ok(bulkSuspendSellersSchema, { body: { sellerProfileIds: ['a'], suspended: false } })).toBe(true);
  });
});
