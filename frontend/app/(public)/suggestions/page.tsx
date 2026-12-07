import { permanentRedirect } from 'next/navigation';

/**
 * /suggestions rendered the exact same feed as /for-you (same
 * SuggestionsPageClient) under a different title, so the site had two
 * indexable URLs for one page. /for-you is the canonical URL.
 */
export default function SuggestionsPage() {
  permanentRedirect('/for-you');
}
