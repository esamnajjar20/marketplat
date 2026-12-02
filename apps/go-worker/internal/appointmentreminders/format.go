package appointmentreminders

import (
	"fmt"
	"strings"
	"time"
)

// textArray renders a Postgres text[] literal so it can be passed as a single
// bind parameter without depending on pgx array helpers in database/sql mode.
func textArray(values []string) string {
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

// FormatGazaDateTime reproduces
// new Intl.DateTimeFormat('ar', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Gaza'})
// as produced by Node 22 / ICU 78 (CLDR 48): "03‏/12‏/2026، 9:30 ص" — Latin
// digits, U+200F before each "/", Arabic comma, 12-hour clock with ص/م. A nil
// location mirrors the Express catch branch (ISO-8601 in UTC).
//
// ICU output can change between CLDR releases; if the production Node ICU
// differs, update this one function (see TestFormatGazaDateTime).
func FormatGazaDateTime(t time.Time, loc *time.Location) string {
	if loc == nil {
		return t.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	l := t.In(loc)
	hour := l.Hour()
	marker := "ص"
	if hour >= 12 {
		marker = "م"
	}
	h12 := hour % 12
	if h12 == 0 {
		h12 = 12
	}
	return fmt.Sprintf("%02d\u200f/%02d\u200f/%04d\u060c %d:%02d %s", l.Day(), int(l.Month()), l.Year(), h12, l.Minute(), marker)
}
