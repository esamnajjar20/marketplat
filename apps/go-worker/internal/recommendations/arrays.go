package recommendations

import (
	"strconv"
	"strings"
)

// stringArray renders a Postgres text[] literal so it can be passed as a
// single bind parameter without depending on pgx array helpers in
// database/sql mode — same convention as appointmentreminders.format.go.
func stringArray(values []string) string {
	var b strings.Builder
	b.WriteByte('{')
	for i, v := range values {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteByte('"')
		b.WriteString(strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v))
		b.WriteByte('"')
	}
	b.WriteByte('}')
	return b.String()
}

// pgTextArrayContains reports whether a Postgres text[] literal (as
// scanned into a Go string, e.g. {Gaza,Rafah}) contains value. Elements
// are plain city names without quoting; a quoted element is unquoted
// first. Used for serviceAreaCities membership checks in Go code.
func pgTextArrayContains(literal, value string) bool {
	trimmed := strings.TrimPrefix(strings.TrimSuffix(literal, "}"), "{")
	if trimmed == "" {
		return false
	}
	for _, el := range strings.Split(trimmed, ",") {
		el = strings.Trim(el, `"`)
		if el == value {
			return true
		}
	}
	return false
}

// float64Array renders a Postgres float8[] literal the same way.
func float64Array(values []float64) string {
	parts := make([]string, len(values))
	for i, v := range values {
		parts[i] = strconv.FormatFloat(v, 'g', -1, 64)
	}
	return "{" + strings.Join(parts, ",") + "}"
}
