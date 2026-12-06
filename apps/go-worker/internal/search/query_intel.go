// Package search is the item-14 Go port of the unified search module:
// searchQueryIntelligence.ts (query analysis) and search.repository.ts
// (the 4-way UNION query). The shadow handler compares ordered result
// IDs against Express; SQL expressions that hit the search_idx GIN
// indexes are transcribed verbatim (setweight/arabic_normalize must
// match the indexed expression or the planner silently drops the index).
package search

import (
	"regexp"
	"strings"
)

// normalizeSearchText mirrors the TS local copy in
// searchQueryIntelligence.ts: alef variants → ا, ى → ي, strip
// tatweel/diacritics, Arabic-Indic digits → Latin, lowercase.
// It deliberately does NOT fold ة→ه (SEARCH-TA-MARBUTA-01).
func normalizeSearchText(input string) string {
	if input == "" {
		return ""
	}
	r := strings.NewReplacer(
		"أ", "ا", "إ", "ا", "آ", "ا", "ٱ", "ا",
		"ى", "ي",
	)
	s := r.Replace(input)
	s = stripRunes(s, func(c rune) bool {
		return c == 'ـ' || (c >= 'ً' && c <= 'ْ')
	})
	s = strings.Map(func(c rune) rune {
		if c >= '٠' && c <= '٩' {
			return '0' + (c - '٠')
		}
		return c
	}, s)
	return strings.ToLower(s)
}

func stripRunes(s string, drop func(rune) bool) string {
	return strings.Map(func(c rune) rune {
		if drop(c) {
			return -1
		}
		return c
	}, s)
}

// synonymGroups mirrors SYNONYM_GROUPS verbatim (one group = one concept).
var synonymGroups = [][]string{
	// هواتف
	{"موبايل", "جوال", "هاتف", "تلفون", "تليفون", "mobile", "phone", "smartphone", "سمارتفون"},
	{"ايفون", "iphone", "آيفون", "اي فون"},
	{"سامسونج", "samsung", "جلاكسي", "galaxy", "galxy"},
	{"شاومي", "xiaomi", "ريدمي", "redmi", "بوكو", "poco"},
	{"هواوي", "huawei", "هونر", "honor"},
	{"اوبو", "oppo", "ريلمي", "realme", "فيفو", "vivo"},
	{"نوكيا", "nokia"},
	// حاسب وتقنية
	{"لابتوب", "لاب", "حاسوب", "كمبيوتر", "نوتبوك", "laptop", "notebook", "pc", "كمبيوترمحمول"},
	{"تابلت", "tablet", "ايباد", "ipad", "لوحة"},
	{"سماعة", "سماعات", "هيدفون", "headset", "headphones", "ايربودز", "airpods", "سماعاتبلوتوث"},
	{"شاحن", "charger", "باوربانك", "powerbank", "بطارية"},
	{"راوتر", "راوترات", "router", "وايفاي", "wifi", "انترنت", "نت"},
	{"شاشة", "مونيتور", "monitor", "تلفزيون", "تلفاز", "tv", "flat"},
	{"كاميرا", "camera", "تصوير", "كانون", "nikon", "sony"},
	{"طابعة", "printer", "سكانر", "scanner"},
	// سيارات ومركبات
	{"سيارة", "سياره", "عربيه", "عربية", "اتومبيل", "car", "auto", "مركبة", "مركبه"},
	{"براد", "بكب", "بيك اب", "pickup", "وانيت", "شاحنة", "truck"},
	{"موتور", "دراجةنارية", "موتوسيكل", "motorcycle", "scooter", "سكوتر"},
	{"قطع", "قطعغيار", "spare", "parts", "ميكانيك"},
	// عقارات
	{"شقة", "شقه", "apartment", "flat", "بيت", "منزل", "دار", "فيلا", "villa", "ارض", "أرض", "plot", "عقار", "عقارات"},
	{"ايجار", "إيجار", "rent", "مستأجر", "للايجار"},
	{"بيع", "sale", "للبيع"},
	// أثاث ومنزل
	{"اثاث", "أثاث", "furniture", "كنب", "sofa", "طاولة", "طاوله", "مكتب", "خزانة", "خزانه", "سرير", "غرفةنوم"},
	{"مطبخ", "kitchen", "اجهزةمطبخ"},
	// ملابس
	{"ملابس", "لبسة", "لبسه", "قميص", "بنطلون", "حذاء", "احذية", "shoes", "clothes", "كوتشي", "جزمة"},
	{"ساعة", "ساعات", "watch", "smartwatch", "ساعةذكية"},
	{"شنطة", "حقيبة", "bag", "backpack"},
	// كهربائيات
	{"ثلاجة", "ثلاجه", "fridge", "refrigerator", "غسالة", "غساله", "washer", "فرن", "ميكروويف", "تكييف", "مكيف", "ac"},
	{"مروحة", "fan", "دفاية", "heater", "سخان"},
	// دراجات وأطفال
	{"دراجة", "دراجة", "بسكليت", "بسكليته", "bike", "bicycle", "سكوتر"},
	{"طفل", "اطفال", "أطفال", "بيبي", "bebe", "baby", "العاب", "ألعاب", "toys", "حضانة"},
	// أغذية ومواد
	{"طعام", "اكل", "مأكولات", "food", "خضار", "فاكهة", "لحمة", "دجاج"},
	// خدمات شائعة في غزة
	{"تصليح", "صيانة", "اصلاح", "إصلاح", "repair", "maintenance"},
	{"سباكة", "سباكه", "سباك", "plumbing"},
	{"كهرباء", "كهربائي", "electric", "electrical"},
	{"نجار", "نجارة", "woodwork", "carpentry"},
	{"دهان", "صباغ", "طلاء", "paint"},
	{"تنظيف", "نظافة", "cleaning"},
	{"توصيل", "دليفري", "delivery", "نقل", "شحن", "سائق"},
	{"دروس", "تدريس", "معلم", "تعليم", "tutor", "teacher"},
	{"حلاقة", "صالون", "كوافير", "barber", "salon"},
	{"خياطة", "خياط", "تعديلملابس"},
	// متاجر وتجارة
	{"متجر", "محل", "دكان", "دكانه", "store", "shop", "market", "سوق", "بقالة", "سوبرماركت"},
	{"جهاز", "اداة", "أداة", "device", "appliance"},
	// صحة
	{"دواء", "ادوية", "صيدلية", "pharmacy", "طبي", "عيادة"},
	// حيوانات
	{"قطة", "قط", "كلب", "حيوانات", "pet", "cat", "dog"},
	// ألعاب وترفيه
	{"بلايستيشن", "playstation", "ps5", "ps4", "xbox", "نينتندو", "العابفيديو"},
}

// commonTypos mirrors COMMON_TYPOS verbatim.
var commonTypos = map[string]string{
	"اديدس":   "اديداس",
	"اديديس":  "اديداس",
	"نايكي":   "نايك",
	"nike":    "نايك",
	"ابل":     "apple",
	"ايفونن":  "ايفون",
	"ايفوننر": "ايفون",
	"اييفون":  "ايفون",
	"سامسنج":  "سامسونج",
	"سامسونغ": "سامسونج",
	"سامسونق": "سامسونج",
	"لابتوو":  "لابتوب",
	"لابtob":  "لابتوب",
	"موبايلل": "موبايل",
	"جواال":   "جوال",
	"جوالل":   "جوال",
	"سيارهه":  "سياره",
	"سياره":   "سيارة",
	"شقق":     "شقة",
	"عقارت":   "عقارات",
	"تلفونن":  "تلفون",
	"كمبيتر":  "كمبيوتر",
	"حاسوبب":  "حاسوب",
	"غسالهه":  "غسالة",
	"ثلاجهه":  "ثلاجة",
	"سكوترر":  "سكوتر",
	"توصيلل":  "توصيل",
	"صيانه":   "صيانة",
	"اصلااح":  "اصلاح",
	"كهربا":   "كهرباء",
	"سباكه":   "سباكة",
}

func normalizedSet(words []string) map[string]bool {
	out := make(map[string]bool, len(words))
	for _, w := range words {
		out[normalizeSearchText(w)] = true
	}
	return out
}

var stopWords = normalizedSet([]string{
	"في", "من", "على", "الى", "إلى", "عن", "مع", "هذا", "هذه", "ذلك", "او", "أو", "و", "يا",
	"سعر", "ثمن", "رخيص", "رخيصه", "رخيصة", "غالي", "جديد", "جديده", "جديدة",
	"مستعمل", "مستعمله", "مستعملة", "ممتاز", "حلو", "كويس", "قريب", "قريبة",
	"ابي", "أبي", "ابغى", "أبغى", "ابحث", "اريد", "أريد", "بدي", "عايز", "عاوز",
	"للبيع", "مطلوب",
	"the", "a", "an", "and", "or", "for", "in", "of", "to",
})

var intentStore = normalizedSet([]string{"متجر", "محل", "دكان", "store", "shop", "market", "سوق", "بقالة"})
var intentService = normalizedSet([]string{
	"خدمة", "خدمه", "خدمات", "تصليح", "صيانة", "اصلاح", "إصلاح", "سباكة", "كهرباء",
	"تنظيف", "توصيل", "نقل", "service", "repair", "دروس", "تدريس",
})
var intentProduct = normalizedSet([]string{"منتج", "سلعة", "سلعه", "product", "جديد", "مستعمل"})
var intentAd = normalizedSet([]string{"اعلان", "إعلان", "ads", "ad", "post"})

var tokenSeparators = regexp.MustCompile(`[\s,،؛;/\\|+\-_]+`)
var nonWordRunes = regexp.MustCompile(`[^\x{0600}-\x{06FF}a-zA-Z0-9]`)
var pluralSuffix = regexp.MustCompile(`(ات|ون|ين|ان)$`)

func sanitizeToken(raw string) string {
	return nonWordRunes.ReplaceAllString(raw, "")
}

func stripDefiniteArticle(token string) string {
	if len([]rune(token)) >= 4 && strings.HasPrefix(token, "ال") {
		return strings.TrimPrefix(token, "ال")
	}
	return token
}

// morphologicalVariants mirrors the TS light morphology: ة↔ه both
// directions (JS-side expansion, NOT normalization), common plurals,
// singular→plural, and alef-wasl stripping.
func morphologicalVariants(token string) []string {
	out := map[string]bool{token: true}
	runes := []rune(token)
	if len(runes) < 2 {
		return []string{token}
	}
	if strings.HasSuffix(token, "ة") {
		out[string(runes[:len(runes)-1])+"ه"] = true
	}
	if strings.HasSuffix(token, "ه") && len(runes) > 2 {
		out[string(runes[:len(runes)-1])+"ة"] = true
	}
	if strings.HasSuffix(token, "ات") && len(runes) > 3 {
		base := string(runes[:len(runes)-2])
		out[base] = true
		out[base+"ه"] = true
		out[base+"ة"] = true
	}
	for _, suffix := range []string{"ون", "ين", "ان"} {
		if strings.HasSuffix(token, suffix) && len(runes) > 3 {
			out[string(runes[:len(runes)-2])] = true
		}
	}
	if !pluralSuffix.MatchString(token) && len(runes) >= 3 {
		out[token+"ات"] = true
		out[token+"ين"] = true
	}
	if strings.HasPrefix(token, "ا") && len(runes) >= 4 {
		out[string(runes[1:])] = true
	}
	return setToSlice(out)
}

func synonymExpand(token string) []string {
	out := map[string]bool{token: true}
	t := token
	if typoFix, ok := commonTypos[t]; ok {
		fixed := normalizeSearchText(typoFix)
		out[fixed] = true
		t = fixed
	}
	for _, group := range synonymGroups {
		normalizedGroup := make([]string, len(group))
		for i, g := range group {
			normalizedGroup[i] = normalizeSearchText(g)
		}
		if contains(normalizedGroup, t) {
			for _, g := range normalizedGroup {
				out[g] = true
			}
		}
	}
	return setToSlice(out)
}

func expandToken(rawToken string) []string {
	cleaned := sanitizeToken(normalizeSearchText(rawToken))
	if cleaned == "" {
		return nil
	}
	base := stripDefiniteArticle(cleaned)
	if stopWords[base] || stopWords[cleaned] {
		return nil
	}

	out := map[string]bool{}
	for _, seed := range setToSlice(map[string]bool{cleaned: true, base: true}) {
		for _, morph := range morphologicalVariants(seed) {
			for _, syn := range synonymExpand(morph) {
				if s := sanitizeToken(syn); s != "" {
					out[s] = true
				}
			}
		}
	}

	var result []string
	for t := range out {
		result = append(result, t)
		if len([]rune(t)) >= 4 {
			result = append(result, t+":*")
		}
	}
	return dedupe(result)
}

func detectIntent(tokens []string) []string {
	var preferred []string
	for _, t := range tokens {
		n := normalizeSearchText(stripDefiniteArticle(t))
		if intentStore[n] {
			preferred = append(preferred, "store")
		}
		if intentService[n] {
			preferred = append(preferred, "service")
		}
		if intentProduct[n] {
			preferred = append(preferred, "product")
		}
		if intentAd[n] {
			preferred = append(preferred, "ad")
		}
	}
	return dedupe(preferred)
}

// IntelligentQuery mirrors IntelligentSearchQuery.
type IntelligentQuery struct {
	Normalized     string
	Concepts       [][]string
	TsQueryString  string // empty = null (no full-text filter)
	PreferredTypes []string
	Expanded       bool
}

// Analyze mirrors analyzeSearchQuery: (a|b|c) & (d|e) per required
// concept, wrapped in arabic_normalize at the SQL call site.
func Analyze(raw string) IntelligentQuery {
	normalized := normalizeSearchText(raw)
	if strings.TrimSpace(normalized) == "" {
		return IntelligentQuery{Normalized: "", Concepts: [][]string{}, PreferredTypes: []string{}}
	}

	var rawTokens []string
	for _, t := range tokenSeparators.Split(normalized, -1) {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			rawTokens = append(rawTokens, trimmed)
		}
	}

	preferredTypes := detectIntent(rawTokens)
	var concepts [][]string
	expanded := false

	for _, rawTok := range rawTokens {
		variants := expandToken(rawTok)
		if len(variants) == 0 {
			continue
		}
		if len(variants) > 1 {
			expanded = true
		}
		var baseOnly []string
		for _, v := range variants {
			baseOnly = append(baseOnly, strings.TrimSuffix(v, ":*"))
		}
		if len(baseOnly) > 1 {
			expanded = true
		}
		concepts = append(concepts, variants)
	}

	// Stop-words-only query → no full-text filter (deliberate; see the
	// TS comment at the same branch).
	if len(concepts) == 0 {
		return IntelligentQuery{Normalized: normalized, Concepts: [][]string{}, PreferredTypes: preferredTypes}
	}

	var parts []string
	for _, alts := range concepts {
		cleaned := dedupe(filterNonEmpty(alts))
		if len(cleaned) == 0 {
			continue
		}
		if len(cleaned) == 1 {
			parts = append(parts, cleaned[0])
		} else {
			parts = append(parts, "("+strings.Join(cleaned, " | ")+")")
		}
	}

	return IntelligentQuery{
		Normalized:     normalized,
		Concepts:       concepts,
		TsQueryString:  strings.Join(parts, " & "),
		PreferredTypes: preferredTypes,
		Expanded:       expanded,
	}
}

func contains(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

func setToSlice(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	return out
}

func dedupe(list []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, item := range list {
		if !seen[item] {
			seen[item] = true
			out = append(out, item)
		}
	}
	return out
}

func filterNonEmpty(list []string) []string {
	var out []string
	for _, item := range list {
		if item != "" {
			out = append(out, item)
		}
	}
	return out
}
