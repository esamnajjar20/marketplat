import { expect, it } from 'vitest';
import { generateMetadata } from '@/app/(public)/store/[slug]/stats/page';

it('uses the actual store statistics route as the canonical path', async () => {
  const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'test-shop' }) });
  expect(String(metadata.alternates?.canonical)).toMatch(/\/store\/test-shop\/stats$/);
});
