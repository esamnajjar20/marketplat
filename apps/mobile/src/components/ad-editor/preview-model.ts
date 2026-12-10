import { normalizeNumericInput } from '@/lib/normalize-numeric-input';

type PreviewDraft = {
  title: string;
  description: string;
  city: string;
  price: string;
  isNegotiable: boolean;
  images: readonly { uri: string }[];
};

/** Display only. Do not use this model to validate, save or upload an ad. */
export function buildAdEditorPreview(draft: PreviewDraft, published: readonly string[]) {
  const rawPrice = normalizeNumericInput(draft.price.trim());
  const images = [...published, ...draft.images.map((image) => image.uri)];
  return {
    cover: images[0],
    imageCount: images.length,
    title: draft.title.trim() || 'عنوان الإعلان غير مضاف',
    description: draft.description.trim(),
    city: draft.city.trim(),
    price: /^\d+(\.\d{1,2})?$/.test(rawPrice) && Number.isFinite(Number(rawPrice)) && Number(rawPrice) > 0
      ? { kind: 'amount', value: Number(rawPrice) } as const
      : { kind: draft.price.trim() ? 'invalid' : 'unset' } as const,
    isNegotiable: draft.isNegotiable,
  };
}
