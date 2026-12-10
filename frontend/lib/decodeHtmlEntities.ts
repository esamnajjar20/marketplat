/**
 * decodeHtmlEntities — display-side repair for OLD activity rows whose
 * titles/descriptions were HTML-escaped before being stored (some more
 * than once). New writes store plain text, so this only changes how
 * legacy rows render: "قهوة &amp; شاي" shows as "قهوة & شاي" again.
 *
 * Safety: the decoded string is still rendered as React text, which
 * re-escapes it for the DOM — decoding can never introduce markup or
 * script execution, only literal characters.
 *
 * Only the entities a standard HTML escaper emits are decoded (whitelist);
 * anything else is left untouched so text that legitimately contains e.g.
 * "&copy;" is not mangled. Iterated (max 3 passes) because some legacy
 * rows were escaped twice ("&amp;amp;").
 */
const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
  '#x2F': '/',
};

const ENTITY_RE = /&(amp|lt|gt|quot|apos|nbsp|#39|#x27|#x2F);/g;

export function decodeHtmlEntities(value: string): string {
  let out = value;
  for (let i = 0; i < 3; i += 1) {
    if (!ENTITY_RE.test(out)) break;
    ENTITY_RE.lastIndex = 0;
    const next = out.replace(ENTITY_RE, (_, name: string) => ENTITY_MAP[name] ?? `&${name};`);
    if (next === out) break;
    out = next;
  }
  return out;
}
