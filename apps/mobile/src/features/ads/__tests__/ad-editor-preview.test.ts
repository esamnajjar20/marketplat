import { describe, expect, it } from 'vitest';
import { buildAdEditorPreview } from '@/components/ad-editor/preview-model';

const draft = { title: '  هاتف  ', description: '  مع الشاحن  ', city: ' غزة ', price: '١٬٢٥٠٫٥٠', isNegotiable: true, images: [{ uri: 'file:///new.jpg' }] };

describe('ad editor preview (display only)', () => {
  it('keeps published photos ahead of new photos and follows displayed reordering', () => {
    const published = ['https://example.test/2.jpg', 'https://example.test/1.jpg'];
    expect(buildAdEditorPreview(draft, published)).toMatchObject({ cover: published[0], imageCount: 3 });
    expect(buildAdEditorPreview(draft, published.slice().reverse()).cover).toBe(published[1]);
    expect(buildAdEditorPreview(draft, [])).toMatchObject({ cover: draft.images[0].uri, imageCount: 1 });
    expect(published[0]).toBe('https://example.test/2.jpg');
  });

  it('normalizes display values without changing the draft', () => {
    expect(buildAdEditorPreview(draft, [])).toMatchObject({
      title: 'هاتف', description: 'مع الشاحن', city: 'غزة', price: { kind: 'amount', value: 1250.5 }, isNegotiable: true,
    });
    expect(draft.price).toBe('١٬٢٥٠٫٥٠');
  });

  it('distinguishes an empty price from a malformed price and supports an empty cover', () => {
    expect(buildAdEditorPreview({ ...draft, title: ' ', price: '', images: [] }, [])).toMatchObject({ imageCount: 0, cover: undefined, title: 'عنوان الإعلان غير مضاف', price: { kind: 'unset' } });
    expect(buildAdEditorPreview({ ...draft, price: '٠' }, []).price.kind).toBe('invalid');
    expect(buildAdEditorPreview({ ...draft, price: '١٢٫٣٤٥' }, []).price.kind).toBe('invalid');
  });
});
