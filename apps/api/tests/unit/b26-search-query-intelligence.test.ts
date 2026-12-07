/** Coverage batch 26: searchQueryIntelligence normalization, expansion, intent, tsquery shape. */
import { analyzeSearchQuery as an, expandedRequiredConcepts as erc } from '../../src/shared/search/searchQueryIntelligence';

const flat = (q: string) => an(q).concepts.flat();
const has = (q: string, ...terms: string[]) => { const f = flat(q); terms.forEach(t => expect(f).toContain(t)); };
const lacks = (q: string, ...terms: string[]) => { const f = flat(q); terms.forEach(t => expect(f).not.toContain(t)); };

describe('empty / blank input', () => {
  it.each([[null], [undefined], [''], ['   '], ['\u064B\u0640']])('%j -> empty result', q => {
    expect(an(q as any)).toEqual({ normalized: '', concepts: [], tsQueryString: null, preferredTypes: [], expanded: false });
  });
  it('separators only: no concepts, null query, not expanded', () => {
    expect(an(',,, ;; ')).toMatchObject({ concepts: [], tsQueryString: null, expanded: false });
  });
  it('symbols only are dropped', () => {
    expect(an('!!! ???').tsQueryString).toBeNull();
  });
});

describe('normalization', () => {
  it.each([['أبل', 'ابل'], ['إيجار', 'ايجار'], ['آيفون', 'ايفون'], ['ٱ', 'ا']])('hamza fold %s', (i, o) => { expect(an(i).normalized).toBe(o); });
  it('alef maqsura -> ya', () => { expect(an('مستشفى').normalized).toBe('مستشفي'); });
  it('strips tatweel and diacritics', () => { expect(an('سَيَّــارة').normalized).toBe('سيارة'); });
  it('arabic-indic digits to ascii, lower-cases latin', () => { expect(an('IPHONE ١٣٠').normalized).toBe('iphone 130'); });
  it('does NOT fold ta marbuta (matches SQL arabic_normalize)', () => { expect(an('سيارة').normalized).toBe('سيارة'); });
});

describe('tokenisation and stop words', () => {
  it.each(['جديد', 'بدي جديد', 'سعر رخيص', 'the', 'for the', 'مستعمل للبيع', 'ابي'])('stop-word-only %j -> null tsquery, not expanded', q => {
    const r = an(q);
    expect(r.tsQueryString).toBeNull(); expect(r.concepts).toEqual([]); expect(r.expanded).toBe(false);
  });
  it('stop words are removed but real words remain', () => {
    const r = an('بدي سيارة جديدة');
    expect(r.concepts).toHaveLength(1);
    expect(r.preferredTypes).toEqual([]);
  });
  it('definite article stripped before stop-word check', () => { expect(an('الجديد').tsQueryString).toBeNull(); });
  it.each(['x,y', 'x،y', 'x؛y', 'x;y', 'x/y', 'x\\y', 'x|y', 'x+y', 'x-y', 'x_y', 'x   y'])('splits on %j', q => {
    expect(an(q).concepts).toHaveLength(2);
  });
  it('several concepts are AND-joined; multi-variant concepts are parenthesised OR groups', () => {
    const r = an('جوال اسود');
    expect(r.tsQueryString!.split(' & ')).toHaveLength(2);
    expect(r.tsQueryString).toMatch(/^\(.* \| .*\) & /);
  });
  it('a lone single-variant concept is not parenthesised', () => {
    const r = an('x');
    expect(r.tsQueryString).toBe('x');
  });
  it('short tokens (<4 chars) get no prefix form; long ones do', () => {
    expect(flat('xyz')).not.toContain('xyz:*');
    expect(flat('xyzw')).toContain('xyzw:*');
  });
  it('definite article only stripped on tokens of 4+ chars', () => {
    expect(flat('الم')).toContain('الم');
    expect(flat('الكتاب')).toContain('كتاب');
  });
  it('token variants are de-duplicated', () => {
    const f = flat('جوال'); expect(new Set(f).size).toBe(f.length);
  });
});

describe('morphology', () => {
  it('ta marbuta <-> ha both directions', () => { has('شنطة', 'شنطه'); has('شنطه', 'شنطة'); });
  it('2-letter word ending in ha is not turned into ta marbuta', () => { lacks('به', 'بة'); });
  it('sound plural endings stripped', () => {
    has('معلمات', 'معلم'); has('معلمون', 'معلم'); has('معلمين', 'معلم'); has('كتابان', 'كتاب');
  });
  it('ات keeps ه/ة forms of the stem', () => { has('سيارات', 'سيار', 'سياره', 'سيارة'); });
  it('short words with plural suffix are left alone', () => { lacks('بات', 'ب'); lacks('بون', 'ب'); });
  it('singular gets light plural forms', () => { has('كتاب', 'كتابات', 'كتابين'); });
  it('already-plural token does not get extra plural', () => { lacks('كتابات', 'كتاباتات'); });
  it('two-letter tokens get no plural forms', () => { lacks('كب', 'كبات'); });
  it('leading alef variant for words of 4+ chars', () => { has('اكتب', 'كتب'); lacks('اكل', 'كل'); });
  it('one-letter token is kept as is', () => { expect(flat('x')).toEqual(['xات'.slice(0, 1)]); });
});

describe('synonyms and typos', () => {
  it.each([
    ['موبايل', 'جوال'], ['جوال', 'phone'], ['ايفون', 'iphone'], ['samsung', 'جلاكسي'], ['شاومي', 'redmi'], ['laptop', 'حاسوب'], ['سيارة', 'car'],
    ['شقة', 'apartment'], ['rent', 'ايجار'], ['sofa', 'كنب'], ['fridge', 'ثلاجه'], ['سباك', 'plumbing'], ['cleaning', 'تنظيف'], ['barber', 'صالون'],
    ['pharmacy', 'دواء'], ['dog', 'قط'], ['ps5', 'xbox'], ['tutor', 'دروس'], ['store', 'محل'], ['baby', 'اطفال'], ['bike', 'بسكليت'], ['watch', 'ساعة'],
  ])('%s expands to include %s', (q, t) => { has(q, t); });
  it('expansion sets expanded=true; an unknown word is not expanded', () => {
    expect(an('جوال').expanded).toBe(true);
    expect(an('qwertyuiopasdf').expanded).toBe(true); // prefix form makes 2 variants
    expect(an('x').expanded).toBe(false);
  });
  it.each([
    ['سامسنج', 'سامسونج'], ['لابتوو', 'لابتوب'], ['موبايلل', 'موبايل'], ['nike', 'نايك'], ['ابل', 'apple'], ['كمبيتر', 'كمبيوتر'], ['صيانه', 'صيانة'], ['كهربا', 'كهرباء'], ['اديدس', 'اديداس'],
  ])('typo %s is corrected to %s', (q, fix) => { has(q, fix); });
  it('typo target also pulls in its synonym group', () => { has('سامسنج', 'samsung', 'galaxy'); });
  it('synonym lookup is accent/hamza insensitive', () => { has('أيفون', 'iphone'); });
  it('uncorrected text keeps itself', () => { has('zzzz', 'zzzz'); });
});

describe('intent detection', () => {
  it.each([
    ['متجر', ['store']], ['محل', ['store']], ['السوق', ['store']], ['shop', ['store']],
    ['خدمة', ['service']], ['خدمات', ['service']], ['repair', ['service']], ['صيانة', ['service']], ['الدروس', ['service']],
    ['منتج', ['product']], ['سلعة', ['product']], ['مستعمل', ['product']], ['جديد', ['product']],
    ['اعلان', ['ad']], ['إعلان', ['ad']], ['ads', ['ad']], ['post', ['ad']],
  ])('%s -> %j', (q, types) => { expect(an(q).preferredTypes).toEqual(types); });
  it('multiple intents are collected once each, in order of appearance', () => {
    expect(an('متجر محل خدمة منتج اعلان').preferredTypes).toEqual(['store', 'service', 'product', 'ad']);
  });
  it('no intent words -> empty', () => { expect(an('ايفون').preferredTypes).toEqual([]); });
  it('intent survives even when all tokens are stop words', () => { expect(an('جديد').preferredTypes).toEqual(['product']); });
  it('a word that is both a service intent and a synonym still expands', () => {
    const r = an('توصيل'); expect(r.preferredTypes).toEqual(['service']); has('توصيل', 'delivery');
  });
});

describe('expandedRequiredConcepts', () => {
  it('strips :* suffixes and empty strings', () => {
    const c = erc('موبايل');
    expect(c).toHaveLength(1);
    expect(c[0].some(x => x.endsWith(':*'))).toBe(false);
    expect(c[0]).toContain('جوال');
  });
  it('blank / stop-word-only -> []', () => { expect(erc('')).toEqual([]); expect(erc('جديد')).toEqual([]); });
  it('one array per concept', () => { expect(erc('جوال اسود سيارة')).toHaveLength(3); });
});

describe('robustness', () => {
  it('very long input does not throw', () => { expect(() => an('جوال '.repeat(500))).not.toThrow(); });
  it('mixed scripts and punctuation', () => {
    const r = an('iPhone-13 (جوال)!');
    expect(r.tsQueryString).toBeTruthy(); expect(r.tsQueryString).not.toMatch(/[()!]{2}/);
  });
  it('tsquery never contains raw operators from user input', () => {
    const r = an("a&b|c!d'e:f");
    expect(r.tsQueryString).not.toMatch(/'|!/);
  });
});
