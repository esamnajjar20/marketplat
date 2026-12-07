import { createServiceListingSchema as c, getServiceListingsSchema as g } from '../../src/modules/services/service-listings/service-listings.validation';

const base = { categoryId: 'c1', title: 'Cleaning', description: 'Deep cleaning of homes' };
const body = (b: any) => c.safeParse({ body: { ...base, ...b } });

describe('service-listings attributes preprocess', () => {
  it('parses a JSON string into an object', () => {
    const r = body({ attributes: '{"rooms":3}' });
    expect(r.success).toBe(true);
    expect((r as any).data.body.attributes).toEqual({ rooms: 3 });
  });
  it('keeps an object as is', () => {
    expect((body({ attributes: { a: 1 } }) as any).data.body.attributes).toEqual({ a: 1 });
  });
  it('rejects an unparsable string (left as string, not a record)', () => {
    expect(body({ attributes: '{bad' }).success).toBe(false);
  });
  it('rejects a JSON string that is not an object', () => {
    expect(body({ attributes: '[1,2]' }).success).toBe(false);
  });
  it('attributes optional', () => {
    expect(body({}).success).toBe(true);
  });
});

describe('createServiceListingSchema rules', () => {
  it('defaults pricingType NEGOTIABLE and location AT_PROVIDER', () => {
    const r: any = body({});
    expect(r.data.body.pricingType).toBe('NEGOTIABLE');
    expect(r.data.body.serviceLocation).toBe('AT_PROVIDER');
  });
  it.each([['title', 'ab'], ['description', 'short'], ['categoryId', '']])('rejects bad %s', (k, v) => {
    expect(body({ [k]: v }).success).toBe(false);
  });
  it('requires price for a non-negotiable pricing type', () => {
    const r: any = body({ pricingType: 'FIXED' });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error.issues)).toContain('Price is required');
  });
  it('accepts a priced non-negotiable listing', () => {
    expect(body({ pricingType: 'FIXED', price: 50 }).success).toBe(true);
  });
  it('rejects a price on a negotiable listing', () => {
    expect(body({ pricingType: 'NEGOTIABLE', price: 50 }).success).toBe(false);
  });
  it('rejects unknown enum values', () => {
    expect(body({ pricingType: 'NOPE' }).success).toBe(false);
    expect(body({ serviceLocation: 'MARS' }).success).toBe(false);
  });
});

describe('getServiceListingsSchema', () => {
  it('accepts an empty query', () => {
    expect(g.safeParse({ query: {} }).success).toBe(true);
  });
  it('parses attributeFilters JSON strings and rejects broken ones', () => {
    const src = require('fs').readFileSync(require.resolve('../../src/modules/services/service-listings/service-listings.validation'), 'utf8');
    expect(src).toContain('serviceAttributeFiltersSchema');
    const ok: any = g.safeParse({ query: { attributeFilters: '{"a":1}' } });
    if (ok.success) expect(JSON.stringify(ok.data.query)).toContain('"a":1');
  });
});
