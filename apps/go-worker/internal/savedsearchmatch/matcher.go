// Package savedsearchmatch implements the saved-search predicate used by the
// transactional outbox worker. Keep its normalization and expansion rules in
// sync with apps/api/src/shared/search/searchTextMatch.ts and
// searchQueryIntelligence.ts. The worker evaluates one bounded database page
// at a time; no request path scans the global saved-search table.
package savedsearchmatch

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"unicode"
)

type EntityType string

const (
	AdEntity      EntityType = "AD"
	ProductEntity EntityType = "PRODUCT"
	ServiceEntity EntityType = "SERVICE_LISTING"
)

type Listing struct {
	Type        EntityType
	OwnerUserID string
	Title       string
	Description string
	City        string
	CategoryID  string
	Condition   string
	Price       *float64
}

type Filters struct {
	Type       string
	Query      string
	City       string
	CategoryID string
	Condition  string
	MinPrice   *float64
	MaxPrice   *float64
}

// Matches decodes the persisted SavedSearch.filters JSON and applies the same
// kind-specific filters and query expansion as the former Node matcher.
func Matches(raw json.RawMessage, listing Listing) bool {
	var values map[string]any
	if len(raw) > 0 && json.Unmarshal(raw, &values) != nil {
		return false
	}
	if values == nil {
		values = map[string]any{}
	}
	filters := Filters{
		Type:       savedSearchTypeValue(values),
		Query:      stringValue(values["q"]),
		City:       stringValue(values["city"]),
		CategoryID: stringValue(values["categoryId"]),
		Condition:  stringValue(values["condition"]),
		MinPrice:   numberPointer(values["minPrice"]),
		MaxPrice:   numberPointer(values["maxPrice"]),
	}
	wantType := "ads"
	switch listing.Type {
	case ProductEntity:
		wantType = "products"
	case ServiceEntity:
		wantType = "services"
	case AdEntity:
		wantType = "ads"
	default:
		return false
	}
	if filters.Type != wantType {
		return false
	}
	if filters.Query != "" && !MatchesSearchQuery([]string{listing.Title, listing.Description}, filters.Query) {
		return false
	}
	if listing.Type == AdEntity {
		if filters.City != "" && strings.ToLower(listing.City) != strings.ToLower(filters.City) {
			return false
		}
		if filters.CategoryID != "" && listing.CategoryID != filters.CategoryID {
			return false
		}
		if filters.Condition != "" && listing.Condition != filters.Condition {
			return false
		}
	} else if filters.CategoryID != "" && listing.CategoryID != filters.CategoryID {
		return false
	}
	if filters.MinPrice != nil && (listing.Price == nil || *listing.Price < *filters.MinPrice) {
		return false
	}
	if filters.MaxPrice != nil && (listing.Price == nil || *listing.Price > *filters.MaxPrice) {
		return false
	}
	return true
}

// savedSearchTypeValue mirrors the TypeScript nullish default exactly:
// missing/null legacy values mean "ads", while an explicitly empty or
// non-string value must not silently become an ads search.
func savedSearchTypeValue(values map[string]any) string {
	value, exists := values["type"]
	if !exists || value == nil {
		return "ads"
	}
	if text, ok := value.(string); ok {
		return text
	}
	return "\x00invalid-saved-search-type"
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}

func numberPointer(value any) *float64 {
	if value == nil {
		return nil
	}
	var number float64
	switch v := value.(type) {
	case float64:
		number = v
	case json.Number:
		parsed, err := v.Float64()
		if err != nil {
			return nil
		}
		number = parsed
	case string:
		parsed, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return nil
		}
		number = parsed
	default:
		return nil
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return nil
	}
	return &number
}

var synonymGroups = []string{
	"موبايل|جوال|هاتف|تلفون|تليفون|mobile|phone|smartphone|سمارتفون",
	"ايفون|iphone|آيفون|اي فون",
	"سامسونج|samsung|جلاكسي|galaxy|galxy",
	"شاومي|xiaomi|ريدمي|redmi|بوكو|poco",
	"هواوي|huawei|هونر|honor",
	"اوبو|oppo|ريلمي|realme|فيفو|vivo",
	"نوكيا|nokia",
	"لابتوب|لاب|حاسوب|كمبيوتر|نوتبوك|laptop|notebook|pc|كمبيوترمحمول",
	"تابلت|tablet|ايباد|ipad|لوحة",
	"سماعة|سماعات|هيدفون|headset|headphones|ايربودز|airpods|سماعاتبلوتوث",
	"شاحن|charger|باوربانك|powerbank|بطارية",
	"راوتر|راوترات|router|وايفاي|wifi|انترنت|نت",
	"شاشة|مونيتور|monitor|تلفزيون|تلفاز|tv|flat",
	"كاميرا|camera|تصوير|كانون|nikon|sony",
	"طابعة|printer|سكانر|scanner",
	"سيارة|سياره|عربيه|عربية|اتومبيل|car|auto|مركبة|مركبه",
	"براد|بكب|بيك اب|pickup|وانيت|شاحنة|truck",
	"موتور|دراجةنارية|موتوسيكل|motorcycle|scooter|سكوتر",
	"قطع|قطعغيار|spare|parts|ميكانيك",
	"شقة|شقه|apartment|flat|بيت|منزل|دار|فيلا|villa|ارض|أرض|plot|عقار|عقارات",
	"ايجار|إيجار|rent|مستأجر|للايجار",
	"بيع|sale|للبيع",
	"اثاث|أثاث|furniture|كنب|sofa|طاولة|طاوله|مكتب|خزانة|خزانه|سرير|غرفةنوم",
	"مطبخ|kitchen|اجهزةمطبخ",
	"ملابس|لبسة|لبسه|قميص|بنطلون|حذاء|احذية|shoes|clothes|كوتشي|جزمة",
	"ساعة|ساعات|watch|smartwatch|ساعةذكية",
	"شنطة|حقيبة|bag|backpack",
	"ثلاجة|ثلاجه|fridge|refrigerator|غسالة|غساله|washer|فرن|ميكروويف|تكييف|مكيف|ac",
	"مروحة|fan|دفاية|heater|سخان",
	"دراجة|بسكليت|بسكليته|bike|bicycle|سكوتر",
	"طفل|اطفال|أطفال|بيبي|bebe|baby|العاب|ألعاب|toys|حضانة",
	"طعام|اكل|مأكولات|food|خضار|فاكهة|لحمة|دجاج",
	"تصليح|صيانة|اصلاح|إصلاح|repair|maintenance",
	"سباكة|سباكه|سباك|plumbing",
	"كهرباء|كهربائي|electric|electrical",
	"نجار|نجارة|woodwork|carpentry",
	"دهان|صباغ|طلاء|paint",
	"تنظيف|نظافة|cleaning",
	"توصيل|دليفري|delivery|نقل|شحن|سائق",
	"دروس|تدريس|معلم|تعليم|tutor|teacher",
	"حلاقة|صالون|كوافير|barber|salon",
	"خياطة|خياط|تعديلملابس",
	"متجر|محل|دكان|دكانه|store|shop|market|سوق|بقالة|سوبرماركت",
	"جهاز|اداة|أداة|device|appliance",
	"دواء|ادوية|صيدلية|pharmacy|طبي|عيادة",
	"قطة|قط|كلب|حيوانات|pet|cat|dog",
	"بلايستيشن|playstation|ps5|ps4|xbox|نينتندو|العابفيديو",
}

var commonTypos = map[string]string{
	"اديدس": "اديداس", "اديديس": "اديداس", "نايكي": "نايك", "nike": "نايك", "ابل": "apple",
	"ايفونن": "ايفون", "ايفوننر": "ايفون", "اييفون": "ايفون", "سامسنج": "سامسونج",
	"سامسونغ": "سامسونج", "سامسونق": "سامسونج", "لابتوو": "لابتوب", "لابtob": "لابتوب",
	"موبايلل": "موبايل", "جواال": "جوال", "جوالل": "جوال", "سيارهه": "سياره", "سياره": "سيارة",
	"شقق": "شقة", "عقارت": "عقارات", "تلفونن": "تلفون", "كمبيتر": "كمبيوتر", "حاسوبب": "حاسوب",
	"غسالهه": "غسالة", "ثلاجهه": "ثلاجة", "سكوترر": "سكوتر", "توصيلل": "توصيل", "صيانه": "صيانة",
	"اصلااح": "اصلاح", "كهربا": "كهرباء", "سباكه": "سباكة",
}

var stopWords = buildSet(strings.Fields("في من على الى عن مع هذا هذه ذلك او و يا سعر ثمن رخيص رخيصه رخيصة غالي جديد جديده جديدة مستعمل مستعمله مستعملة ممتاز حلو كويس قريب قريبه قريبة ابي ابغى ابحث اريد بدي عايز عاوز للبيع مطلوب the a an and or for in of to"))
var optionalModifiers = buildSet(strings.Fields("اسود ابيض احمر ازرق اخضر اصفر بني رمادي ذهبي فضي بنفسجي برتقالي وردي كحلي بيج كريمي جديد جديدة مستعمل مستعملة مستخدم مستخدمة ممتاز ممتازة نظيف نظيفة اصلي اصلية خام ممتازه نظيفه"))

var synonyms = buildSynonyms()

func buildSet(values []string) map[string]struct{} {
	result := make(map[string]struct{}, len(values))
	for _, value := range values {
		result[normalize(value)] = struct{}{}
	}
	return result
}

func buildSynonyms() map[string][]string {
	result := make(map[string][]string)
	for _, group := range synonymGroups {
		values := strings.Split(group, "|")
		normalized := make([]string, 0, len(values))
		for _, value := range values {
			value = normalize(value)
			if value != "" {
				normalized = append(normalized, value)
			}
		}
		for _, value := range normalized {
			// A term can legitimately appear in more than one curated concept
			// group (for example "flat" and "scooter"). Node checks every
			// group and unions all matching alternatives; preserve that behavior
			// instead of letting the last group overwrite earlier synonyms.
			result[value] = uniqueStrings(append(result[value], normalized...))
		}
	}
	return result
}

// normalizeSearchText mirrors searchTextMatch.ts exactly: Arabic letter-shape
// normalization, tashkeel/tatweel removal and lowercasing. Arabic-Indic digits
// are intentionally NOT folded here because the Node haystack normalizer does
// not fold them.
func normalizeSearchText(input string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(input) {
		switch {
		case r == 'أ' || r == 'إ' || r == 'آ' || r == 'ٱ':
			b.WriteRune('ا')
		case r == 'ى':
			b.WriteRune('ي')
		case r == 'ـ' || (r >= '\u064b' && r <= '\u0652'):
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// normalizeIntelligenceText mirrors searchQueryIntelligence.ts. That helper
// additionally maps Arabic-Indic digits to Western digits for query expansion.
func normalizeIntelligenceText(input string) string {
	var b strings.Builder
	for _, r := range normalizeSearchText(input) {
		if r >= '٠' && r <= '٩' {
			b.WriteRune(rune('0' + (r - '٠')))
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// normalize is used for curated dictionary entries, which follow the query
// intelligence normalization rules.
func normalize(input string) string { return normalizeIntelligenceText(input) }

func splitTokens(value string, querySeparators bool) []string {
	return strings.FieldsFunc(value, func(r rune) bool {
		if unicode.IsSpace(r) || strings.ContainsRune(",،؛;/\\|", r) {
			return true
		}
		return querySeparators && strings.ContainsRune("+-_", r)
	})
}

func sanitizeToken(value string) string {
	var b strings.Builder
	for _, r := range value {
		if (r >= '\u0600' && r <= '\u06ff') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func stripArticle(token string) string {
	if len([]rune(token)) >= 4 && strings.HasPrefix(token, "ال") {
		return strings.TrimPrefix(token, "ال")
	}
	return token
}

func morphs(token string) []string {
	out := map[string]struct{}{token: {}}
	runes := []rune(token)
	if len(runes) < 2 {
		return mapKeys(out)
	}
	if strings.HasSuffix(token, "ة") {
		out[strings.TrimSuffix(token, "ة")+"ه"] = struct{}{}
	}
	if strings.HasSuffix(token, "ه") && len(runes) > 2 {
		out[strings.TrimSuffix(token, "ه")+"ة"] = struct{}{}
	}
	if strings.HasSuffix(token, "ات") && len(runes) > 3 {
		base := strings.TrimSuffix(token, "ات")
		out[base] = struct{}{}
		out[base+"ه"] = struct{}{}
		out[base+"ة"] = struct{}{}
	}
	for _, suffix := range []string{"ون", "ين", "ان"} {
		if strings.HasSuffix(token, suffix) && len(runes) > 3 {
			out[strings.TrimSuffix(token, suffix)] = struct{}{}
		}
	}
	if !(strings.HasSuffix(token, "ات") || strings.HasSuffix(token, "ون") || strings.HasSuffix(token, "ين") || strings.HasSuffix(token, "ان")) && len(runes) >= 3 {
		out[token+"ات"] = struct{}{}
		out[token+"ين"] = struct{}{}
	}
	if strings.HasPrefix(token, "ا") && len(runes) >= 4 {
		out[strings.TrimPrefix(token, "ا")] = struct{}{}
	}
	return mapKeys(out)
}

func mapKeys(values map[string]struct{}) []string {
	out := make([]string, 0, len(values))
	for value := range values {
		out = append(out, value)
	}
	return out
}

func synonymExpand(token string) []string {
	out := map[string]struct{}{token: {}}
	current := token
	if typo, ok := commonTypos[current]; ok {
		current = normalize(typo)
		out[current] = struct{}{}
	}
	for _, value := range synonyms[current] {
		out[value] = struct{}{}
	}
	return mapKeys(out)
}

func expandToken(raw string) []string {
	cleaned := sanitizeToken(normalize(raw))
	if cleaned == "" {
		return nil
	}
	base := stripArticle(cleaned)
	if _, found := stopWords[base]; found {
		return nil
	}
	if _, found := stopWords[cleaned]; found {
		return nil
	}
	out := map[string]struct{}{}
	for _, seed := range uniqueStrings([]string{cleaned, base}) {
		for _, morph := range morphs(seed) {
			for _, synonym := range synonymExpand(morph) {
				cleanedSynonym := sanitizeToken(synonym)
				if cleanedSynonym != "" {
					out[cleanedSynonym] = struct{}{}
				}
			}
		}
	}
	return mapKeys(out)
}

func uniqueStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if _, ok := seen[value]; !ok {
			seen[value] = struct{}{}
			out = append(out, value)
		}
	}
	return out
}

func MatchesSearchQuery(haystacks []string, rawQuery string) bool {
	var joined strings.Builder
	for _, value := range haystacks {
		if value != "" {
			joined.WriteString(value)
			joined.WriteByte(' ')
		}
	}
	// Node uses searchTextMatch.normalizeSearchText for the haystack and the
	// query's fallback tokenization, but searchQueryIntelligence's separate
	// normalizer for expanded concepts.
	haystackText := normalizeSearchText(joined.String())
	query := normalizeSearchText(rawQuery)
	tokens := splitTokens(query, false)
	if len(tokens) == 0 {
		return true
	}
	haystackWords := splitTokens(haystackText, false)

	intelligenceQuery := normalizeIntelligenceText(rawQuery)
	concepts := make([][]string, 0, len(tokens))
	for _, token := range splitTokens(intelligenceQuery, true) {
		variants := expandToken(token)
		if len(variants) > 0 {
			concepts = append(concepts, variants)
		}
	}
	if len(concepts) > 0 {
		// Keep the exact optional-concept rule from matchesSearchQuery(): a
		// concept is optional only when every expanded alternative (after
		// removing a leading definite article) is itself an optional modifier.
		coreConcepts := make([][]string, 0, len(concepts))
		for _, alternatives := range concepts {
			allOptional := len(alternatives) > 0
			for _, alternative := range alternatives {
				if !isOptionalModifier(strings.TrimPrefix(alternative, "ال")) {
					allOptional = false
					break
				}
			}
			if !allOptional {
				coreConcepts = append(coreConcepts, alternatives)
			}
		}
		required := concepts
		if len(coreConcepts) > 0 {
			required = coreConcepts
		}
		for _, alternatives := range required {
			matched := false
			for _, candidate := range alternatives {
				if tokenMatches(haystackText, haystackWords, candidate) {
					matched = true
					break
				}
			}
			if !matched {
				return false
			}
		}
		return true
	}

	core := make([]string, 0, len(tokens))
	for _, token := range tokens {
		if !isOptionalModifier(token) {
			core = append(core, token)
		}
	}
	if len(core) == 0 {
		core = tokens
	}
	for _, token := range core {
		if !tokenMatches(haystackText, haystackWords, token) {
			return false
		}
	}
	return true
}

func isOptionalModifier(token string) bool {
	if _, ok := optionalModifiers[token]; ok {
		return true
	}
	if len([]rune(token)) > 1 && (strings.HasPrefix(token, "و") || strings.HasPrefix(token, "ف")) {
		stripped := []rune(token)[1:]
		_, ok := optionalModifiers[string(stripped)]
		return ok
	}
	return false
}

func tokenMatches(text string, words []string, token string) bool {
	if strings.Contains(text, token) {
		return true
	}
	maxDistance := allowedDistance(len([]rune(token)))
	if maxDistance == 0 {
		return false
	}
	for _, word := range words {
		if levenshtein(token, word) <= maxDistance {
			return true
		}
	}
	return false
}

func allowedDistance(length int) int {
	if length <= 3 {
		return 0
	}
	if length <= 5 {
		return 1
	}
	if length <= 9 {
		return 2
	}
	return 3
}

func levenshtein(a, b string) int {
	ar, br := []rune(a), []rune(b)
	if len(ar) == 0 {
		return len(br)
	}
	if len(br) == 0 {
		return len(ar)
	}
	previous := make([]int, len(br)+1)
	for j := range previous {
		previous[j] = j
	}
	for i, ca := range ar {
		current := make([]int, len(br)+1)
		current[0] = i + 1
		for j, cb := range br {
			cost := 0
			if ca != cb {
				cost = 1
			}
			current[j+1] = min(current[j]+1, previous[j+1]+1, previous[j]+cost)
		}
		previous = current
	}
	return previous[len(br)]
}
