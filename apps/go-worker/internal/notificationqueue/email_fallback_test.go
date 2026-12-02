package notificationqueue

import (
	"strings"
	"testing"
	"time"
)

func TestUserWantsEmailFallbackRequiresExplicitTrue(t *testing.T) {
	cases := []struct {
		name string
		raw  []byte
		want bool
	}{
		{name: "enabled", raw: []byte(`{"emailFallback":true}`), want: true},
		{name: "disabled", raw: []byte(`{"emailFallback":false}`)},
		{name: "missing", raw: []byte(`{"newMessage":true}`)},
		{name: "invalid json", raw: []byte(`not-json`)},
		{name: "array", raw: []byte(`[]`)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := userWantsEmailFallback(tc.raw); got != tc.want {
				t.Fatalf("userWantsEmailFallback() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestSummarizeEmailDigestCapsItemsAndKeepsUnreadTotal(t *testing.T) {
	items := []digestItem{
		{Title: "one"}, {Title: "two"}, {Title: "three"},
		{Title: "four"}, {Title: "five"}, {Title: "six"},
	}
	got := summarizeEmailDigest(items, 9)
	if len(got.Shown) != emailFallbackMaxItems {
		t.Fatalf("shown items = %d, want %d", len(got.Shown), emailFallbackMaxItems)
	}
	if got.More != 4 {
		t.Fatalf("more = %d, want 4", got.More)
	}
	if got.Subject != "لديك 9 إشعارات غير مقروءة — سوق غزة" {
		t.Fatalf("unexpected subject: %q", got.Subject)
	}
}

func TestBuildNotificationDigestEmailEscapesUserContentAndUsesConfiguredBaseURL(t *testing.T) {
	message := buildNotificationDigestEmail("https://market.example/", "user@example.com", digestSummary{
		Subject: "رسالة اختبار",
		Shown:   []digestItem{{Title: `<script>alert(1)</script>`, Body: `A & B <img src=x>`}},
		More:    2,
	})
	if message.To != "user@example.com" {
		t.Fatalf("To = %q", message.To)
	}
	if !strings.Contains(message.HTML, "https://market.example/notifications") {
		t.Fatalf("inbox URL missing from HTML: %s", message.HTML)
	}
	if strings.Contains(message.HTML, "<script>") || strings.Contains(message.HTML, "<img") {
		t.Fatalf("untrusted notification content was not escaped: %s", message.HTML)
	}
	if !strings.Contains(message.HTML, "&lt;script&gt;") || !strings.Contains(message.HTML, "A &amp; B &lt;img") {
		t.Fatalf("expected escaped notification content: %s", message.HTML)
	}
	if !strings.Contains(message.Text, "https://market.example/settings?tab=notifications") {
		t.Fatalf("settings URL missing from text body: %s", message.Text)
	}
}

func TestNotificationDigestTemplateMatchesAPIBytes(t *testing.T) {
	message := buildNotificationDigestEmail("https://market.example", "user@example.com", digestSummary{
		Subject: "رسالة — سوق غزة",
		Shown:   []digestItem{{Title: "عنوان", Body: "نص"}},
	})
	wantText := "لديك إشعارات لم تقرأها في سوق غزة:\n\n• عنوان: نص\n\nافتح إشعاراتك: https://market.example/notifications\n\nلإيقاف هذه الرسائل: https://market.example/settings?tab=notifications"
	if message.Text != wantText {
		t.Fatalf("text template mismatch:\n got: %q\nwant: %q", message.Text, wantText)
	}
	wantHTML := `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1a1a1a;">
        <h2 style="margin-bottom: 16px;">لديك إشعارات لم تقرأها</h2>
        <ul style="padding:0 20px 0 0; margin:0 0 16px;"><li style="margin:0 0 12px;"><strong>عنوان</strong><br><span style="color:#444;">نص</span></li></ul>
        
        <p style="margin: 24px 0;">
          <a href="https://market.example/notifications"
             style="background:#16a34a;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;display:inline-block;">
            فتح الإشعارات
          </a>
        </p>
        <p style="color:#666;font-size:12px;">وصلتك هذه الرسالة لأنك فعّلت «التنبيه بالبريد عند عدم القراءة». يمكنك إيقافها من <a href="https://market.example/settings?tab=notifications">إعدادات الإشعارات</a>.</p>
      </div>
    `
	if message.HTML != wantHTML {
		t.Fatalf("HTML template mismatch:\n got: %q\nwant: %q", message.HTML, wantHTML)
	}
}

func TestEvaluateQuietHoursAtUsesUserTimezoneAndHandlesOvernightWindow(t *testing.T) {
	location, err := time.LoadLocation("Asia/Gaza")
	if err != nil {
		t.Skipf("Asia/Gaza timezone database unavailable: %v", err)
	}
	now := time.Date(2026, time.December, 2, 23, 0, 30, 0, location)
	got := evaluateQuietHoursAt(map[string]any{
		"quietHoursEnabled":  true,
		"quietHoursStart":    "22:00",
		"quietHoursEnd":      "08:00",
		"quietHoursTimeZone": "Asia/Gaza",
	}, false, now)
	if !got.Blocked {
		t.Fatal("expected quiet hours to block at 23:00 in Asia/Gaza")
	}
	if got.ResumeInMs != 32_370_000 {
		t.Fatalf("ResumeInMs = %d, want 32370000", got.ResumeInMs)
	}
}

func TestEvaluateQuietHoursUrgentBehaviorMatchesAPIContract(t *testing.T) {
	location := time.FixedZone("test", 0)
	now := time.Date(2026, time.December, 2, 23, 0, 0, 0, location)
	prefs := map[string]any{
		"quietHoursEnabled":     true,
		"quietHoursStart":       "22:00",
		"quietHoursEnd":         "08:00",
		"quietHoursTimeZone":    "UTC",
		"quietHoursAllowUrgent": true,
	}
	if got := evaluateQuietHoursAt(prefs, true, now); got.Blocked {
		t.Fatal("urgent notification should bypass quiet hours when allowed")
	}
	prefs["quietHoursAllowUrgent"] = false
	if got := evaluateQuietHoursAt(prefs, true, now); !got.Blocked {
		t.Fatal("urgent notification should be blocked when user disables urgent bypass")
	}
}

func TestParseClockMirrorsAPIClampAndFallbackRules(t *testing.T) {
	if h, m := parseClock("99:77", 22, 0); h != 23 || m != 59 {
		t.Fatalf("parseClock(99:77) = %02d:%02d, want 23:59", h, m)
	}
	if h, m := parseClock("1:05", 22, 0); h != 1 || m != 5 {
		t.Fatalf("parseClock(1:05) = %02d:%02d, want 01:05", h, m)
	}
	if h, m := parseClock("22:00junk", 22, 0); h != 22 || m != 0 {
		t.Fatalf("malformed time should use fallback 22:00, got %02d:%02d", h, m)
	}
	if h, m := parseClock("-1:05", 22, 0); h != 22 || m != 0 {
		t.Fatalf("negative time should use fallback 22:00, got %02d:%02d", h, m)
	}
}
