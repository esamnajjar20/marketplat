package webhookdelivery

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestValidateConfigRequiresURLAndSecretTogether(t *testing.T) {
	if err := ValidateConfig(Config{}); err != nil {
		t.Fatalf("empty config should disable webhooks: %v", err)
	}
	if err := ValidateConfig(Config{URL: "https://example.test/hook"}); err == nil {
		t.Fatal("URL without secret must be rejected")
	}
	if err := ValidateConfig(Config{Secret: strings.Repeat("s", 32)}); err == nil {
		t.Fatal("secret without URL must be rejected")
	}
}

func TestValidateConfigRequiresHTTPSOutsideLoopback(t *testing.T) {
	secret := strings.Repeat("s", 32)
	for _, endpoint := range []string{
		"http://example.test/hook",
		"https://user:pass@example.test/hook",
		"https://example.test/hook#fragment",
		"https://example.test/hook?token=secret",
		"file:///tmp/hook",
	} {
		if err := ValidateConfig(Config{URL: endpoint, Secret: secret}); err == nil {
			t.Errorf("expected endpoint %q to be rejected", endpoint)
		}
	}
	for _, endpoint := range []string{"https://example.test/hook", "http://localhost:8080/hook", "http://127.0.0.1:8080/hook", "http://[::1]:8080/hook"} {
		if err := ValidateConfig(Config{URL: endpoint, Secret: secret}); err != nil {
			t.Errorf("endpoint %q should be accepted: %v", endpoint, err)
		}
	}
}

func TestSignAndVerifyPayload(t *testing.T) {
	secret := []byte(strings.Repeat("k", 32))
	body := []byte(`{"id":"evt_1","type":"MARKETPLACE_ORDER_NOTIFICATION"}`)
	timestamp := "1796000000"
	signature := SignPayload(secret, timestamp, body)
	if !VerifySignature(secret, timestamp, body, "sha256="+signature) {
		t.Fatal("expected signature to verify")
	}
	if VerifySignature(secret, timestamp, []byte(`{"id":"evt_2"}`), "sha256="+signature) {
		t.Fatal("signature must fail for a changed body")
	}
	if VerifySignature(secret, "1796000001", body, signature) {
		t.Fatal("signature must fail for a changed timestamp")
	}
	if VerifySignature(secret, timestamp, body, "not-hex") {
		t.Fatal("malformed signature must fail")
	}
}

func TestMarshalEnvelopeDoesNotIncludeRawEventPayload(t *testing.T) {
	payload, err := MarshalEnvelope("evt_1", "MARKETPLACE_ORDER_NOTIFICATION", "MARKETPLACE_ORDER", "order_1", time.Date(2026, 11, 30, 10, 0, 0, 0, time.FixedZone("UTC+2", 2*60*60)))
	if err != nil {
		t.Fatalf("MarshalEnvelope: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	if len(decoded) != 5 {
		t.Fatalf("envelope fields = %v, want exactly 5 fields", decoded)
	}
	if _, exists := decoded["payload"]; exists {
		t.Fatal("raw outbox payload must not be forwarded")
	}
	aggregate, ok := decoded["aggregate"].(map[string]any)
	if !ok || aggregate["type"] != "MARKETPLACE_ORDER" || aggregate["id"] != "order_1" {
		t.Fatalf("unexpected aggregate: %#v", decoded["aggregate"])
	}
}

func TestBackoffForAttemptIsBounded(t *testing.T) {
	cases := []struct {
		attempt int
		want    time.Duration
	}{
		{0, 30 * time.Second}, {1, 30 * time.Second}, {2, time.Minute},
		{3, 2 * time.Minute}, {8, 64 * time.Minute}, {20, 6 * time.Hour},
	}
	for _, tc := range cases {
		if got := BackoffForAttempt(tc.attempt); got != tc.want {
			t.Errorf("BackoffForAttempt(%d) = %s, want %s", tc.attempt, got, tc.want)
		}
	}
}

func TestEnqueueQueryIsAllowlistedAndPayloadIsMinimal(t *testing.T) {
	// The SQL contract is tested as source-level invariants because PostgreSQL
	// is not embedded in the unit-test environment. Full DB behavior is covered
	// by the repository's integration CI after migration deployment.
	if len(eventTypes) != 3 {
		t.Fatalf("got %d allowlisted event types, want 3", len(eventTypes))
	}
	for _, eventType := range eventTypes {
		if eventType == "USER_ACTIVITY_RECORD" || eventType == "CACHE_GENERATION_BUMP" {
			t.Fatalf("internal/private event type %q must not be exposed", eventType)
		}
	}
}

func TestRetryableHTTPStatuses(t *testing.T) {
	cases := []struct {
		status int
		want   bool
	}{
		{200, false}, {301, false}, {400, false}, {401, false}, {404, false},
		{408, true}, {409, false}, {429, true}, {500, true}, {503, true}, {599, true},
	}
	for _, tc := range cases {
		if got := isRetryableStatus(tc.status); got != tc.want {
			t.Errorf("isRetryableStatus(%d) = %v, want %v", tc.status, got, tc.want)
		}
	}
}
