/** Short Arabic label ("Chrome على Windows") for a raw User-Agent string. */
export function formatUserAgent(ua: string | null | undefined): string {
  if (!ua || !ua.trim()) return 'جهاز غير معروف';
  const browser =
    /Edg(?:e|A|iOS)?\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : null;
  const os =
    /Windows/.test(ua) ? 'Windows'
    : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Linux|X11/.test(ua) ? 'Linux'
    : null;
  if (browser && os) return `${browser} على ${os}`;
  if (browser) return browser;
  if (os) return os;
  return 'جهاز غير معروف';
}
