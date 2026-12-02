package appointmentreminders

import (
	"testing"
	"time"
)

func TestFormatGazaDateTimeMatchesNodeICU(t *testing.T) {
	loc, err := time.LoadLocation(TimeZone)
	if err != nil {
		t.Skip("tzdata unavailable")
	}
	// Expected values were produced by Node 22 (ICU 78) Intl.DateTimeFormat('ar', ...).
	cases := map[string]string{
		"2026-12-03T07:30:00Z": "03\u200f/12\u200f/2026\u060c 9:30 ص",
		"2026-07-01T18:05:00Z": "01\u200f/07\u200f/2026\u060c 9:05 م",
		"2026-12-03T22:00:00Z": "04\u200f/12\u200f/2026\u060c 12:00 ص",
		"2026-12-03T10:00:00Z": "03\u200f/12\u200f/2026\u060c 12:00 م",
	}
	for iso, want := range cases {
		ts, _ := time.Parse(time.RFC3339, iso)
		if got := FormatGazaDateTime(ts, loc); got != want {
			t.Errorf("%s: got %q want %q", iso, got, want)
		}
	}
}

func TestFormatGazaDateTimeFallsBackToISO(t *testing.T) {
	ts := time.Date(2026, 12, 3, 7, 30, 0, 0, time.UTC)
	if got := FormatGazaDateTime(ts, nil); got != "2026-12-03T07:30:00.000Z" {
		t.Fatalf("got %q", got)
	}
}

func TestBodiesMatchExpressTemplates(t *testing.T) {
	ts := time.Date(2026, 12, 3, 7, 30, 0, 0, time.UTC)
	if got := reviewKind.bodyFor("تنظيف", ts, nil); got != "كيف كانت تجربتك مع \"تنظيف\"؟ شاركنا تقييمك" {
		t.Fatalf("review body: %q", got)
	}
	if got := reminderKind.bodyFor("تنظيف", ts, nil); got != "موعدك لخدمة \"تنظيف\" — 2026-12-03T07:30:00.000Z" {
		t.Fatalf("reminder body: %q", got)
	}
}

func TestTextArrayEscapes(t *testing.T) {
	if got := textArray([]string{`a"b`, `c\d`}); got != `{"a\"b","c\\d"}` {
		t.Fatalf("got %s", got)
	}
}
