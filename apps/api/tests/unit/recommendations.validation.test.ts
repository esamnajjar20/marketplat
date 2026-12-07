import { getRecommendationsSchema } from '../../src/modules/discovery/recommendations/recommendations.validation';

const parse = (query: Record<string, unknown>) => getRecommendationsSchema.safeParse({ query });

describe('getRecommendationsSchema', () => {
  it('accepts an empty query', () => {
    expect(parse({}).success).toBe(true);
  });

  it('accepts every recommendation type and rejects unknown ones', () => {
    for (const type of ['ad', 'product', 'service', 'store', 'provider', 'mixed']) {
      expect(parse({ type }).success).toBe(true);
    }
    expect(parse({ type: 'video' }).success).toBe(false);
  });

  it('bounds the limit between 1 and 24', () => {
    expect(parse({ limit: '24' }).success).toBe(true);
    expect(parse({ limit: '25' }).success).toBe(false);
    expect(parse({ limit: '0' }).success).toBe(false);
  });

  it('requires lat and lng together and keeps them in range', () => {
    const lone = parse({ lat: '31.5' });
    expect(lone.success).toBe(false);
    expect(lone.error?.issues[0].message).toBe('lat and lng must be provided together');
    expect(parse({ lng: '34.4' }).success).toBe(false);
    const both = parse({ lat: '31.5', lng: '34.4' });
    expect(both.success).toBe(true);
    if (both.success) expect(both.data.query).toMatchObject({ lat: 31.5, lng: 34.4 });
    expect(parse({ lat: '91', lng: '0' }).success).toBe(false);
    expect(parse({ lat: '0', lng: '-181' }).success).toBe(false);
  });

  it('accepts the exclusion ids and city, and rejects empty values', () => {
    expect(parse({ excludeAdId: 'a', excludeProductId: 'p', excludeServiceListingId: 's', excludeStoreId: 't', serviceTypeId: 'x', city: 'Gaza' }).success).toBe(true);
    expect(parse({ excludeAdId: '' }).success).toBe(false);
    expect(parse({ city: 'x'.repeat(101) }).success).toBe(false);
  });
});
