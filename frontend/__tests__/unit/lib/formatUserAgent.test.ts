import { describe, expect, it } from 'vitest';
import { formatUserAgent } from '@/lib/formatUserAgent';

describe('formatUserAgent', () => {
  it('labels desktop Chrome on Linux', () => {
    expect(formatUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toBe('Chrome على Linux');
  });
  it('labels Safari on iPhone and Edge on Windows', () => {
    expect(formatUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1')).toBe('Safari على iOS');
    expect(formatUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0')).toBe('Edge على Windows');
  });
  it('falls back for empty values', () => {
    expect(formatUserAgent(null)).toBe('جهاز غير معروف');
    expect(formatUserAgent('')).toBe('جهاز غير معروف');
  });
});
