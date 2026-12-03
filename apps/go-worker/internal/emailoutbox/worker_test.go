package emailoutbox

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProviderConfiguredRequiresCompleteProvider(t *testing.T) {
	tests := []struct {
		name   string
		config Config
		want   bool
	}{
		{name: "empty", want: false},
		{name: "resend without sender", config: Config{ResendAPIKey: "key"}, want: false},
		{name: "resend complete", config: Config{ResendAPIKey: "key", SMTPFromEmail: "noreply@example.com"}, want: true},
		{name: "smtp without password", config: Config{SMTPHost: "smtp.example.com", SMTPUser: "user", SMTPFromEmail: "noreply@example.com"}, want: false},
		{name: "smtp complete", config: Config{SMTPHost: "smtp.example.com", SMTPUser: "user", SMTPPassword: "password", SMTPFromEmail: "noreply@example.com"}, want: true},
		{name: "gmail complete", config: Config{GmailUser: "user@example.com", GoogleClientID: "id", GoogleClientSecret: "secret", GoogleRefreshToken: "refresh"}, want: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := test.config.ProviderConfigured(); got != test.want {
				t.Fatalf("ProviderConfigured() = %v, want %v", got, test.want)
			}
		})
	}
}

func TestDecryptAuthenticatedPayload(t *testing.T) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	idempotency := "a1b2c3"
	plain, _ := json.Marshal(email{To: "user@example.com", Subject: "Verify", HTML: "<p>hi</p>", Text: "hi"})
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		t.Fatal(err)
	}
	ciphertext := gcm.Seal(nonce, nonce, plain, []byte(idempotency))
	w := &Worker{key: key}
	got, err := w.decrypt(idempotency, ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	if got.To != "user@example.com" || got.Subject != "Verify" || got.Text != "hi" {
		t.Fatalf("unexpected decrypted email: %#v", got)
	}
	if _, err := w.decrypt("wrong-key", ciphertext); err == nil {
		t.Fatal("expected authentication failure for wrong AAD")
	}
}

func TestSendResendUsesIdempotencyKey(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != http.MethodPost {
			t.Errorf("method = %s", r.Method)
		}
		if r.Header.Get("Idempotency-Key") != "dedupe-1" {
			t.Errorf("missing idempotency key")
		}
		if r.Header.Get("Authorization") != "Bearer resend-secret" {
			t.Errorf("missing bearer token")
		}
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), "user@example.com") || !strings.Contains(string(body), "subject") {
			t.Errorf("unexpected provider body: %s", body)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	w := &Worker{config: Config{ResendAPIKey: "resend-secret", SMTPFromEmail: "noreply@example.com", SMTPFromName: "MarketPlat"}, httpClient: server.Client()}
	w.httpClient = &http.Client{Transport: rewriteTransport{base: server.Client().Transport, target: server.URL}}
	err := w.sendResend(context.Background(), "dedupe-1", email{To: "user@example.com", Subject: "subject", HTML: "<p>body</p>", Text: "body"})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("provider calls = %d", calls)
	}
}

type rewriteTransport struct {
	base   http.RoundTripper
	target string
}

func (r rewriteTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	copy := request.Clone(request.Context())
	copy.URL.Scheme = "http"
	copy.URL.Host = strings.TrimPrefix(r.target, "http://")
	return r.base.RoundTrip(copy)
}

func TestValidateEmailRejectsHeaderAndRecipientInjection(t *testing.T) {
	if err := validateEmail(email{To: "bad address", Subject: "hello", Text: "x"}); err == nil {
		t.Fatal("expected invalid recipient")
	}
	if err := validateEmail(email{To: "user@example.com", Subject: "\r\nBcc: victim@example.com", Text: "x"}); err == nil {
		t.Fatal("expected CR/LF header injection to be rejected")
	}
}

func TestIdempotencyAADIsNotIgnored(t *testing.T) {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	idempotency := "key"
	plain, _ := json.Marshal(email{To: "u@example.com", Subject: "subject"})
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	nonce := make([]byte, gcm.NonceSize())
	_, _ = rand.Read(nonce)
	sealed := gcm.Seal(nonce, nonce, plain, []byte(idempotency))
	w := &Worker{key: key}
	if _, err := w.decrypt("modified", sealed); err == nil {
		t.Fatal("tampered idempotency key must fail authentication")
	}
}

func TestEmailIdempotencyKeyMatchesAPIHashContract(t *testing.T) {
	message := Message{
		To:      " USER@Example.COM ",
		Subject: "Subject",
		HTML:    "<p>x</p>",
		Text:    "x",
	}
	const want = "1b61f620d1a3677fdada73957c9a565619adcb4ba9fd54bfdbe2f297474f38cb"
	if got := emailIdempotencyKey(message); got != want {
		t.Fatalf("emailIdempotencyKey() = %s, want %s", got, want)
	}
}

func TestEmailIdempotencyScopeSeparatesLaterDigestGenerations(t *testing.T) {
	message := Message{To: "user@example.com", Subject: "same", HTML: "same", Text: "same"}
	const apiScopedHash = "e01dfaaa046818cfdafba9ffe27176bea32d4061b694f6fd36457f81bc4904cf"
	first := emailIdempotencyKey(message, "job-1")
	if first != apiScopedHash {
		t.Fatalf("scoped key = %s, want API hash %s", first, apiScopedHash)
	}
	firstRetry := emailIdempotencyKey(message, "job-1")
	second := emailIdempotencyKey(message, "job-2")
	if first != firstRetry {
		t.Fatal("retries of one queue generation must share an idempotency key")
	}
	if first == second {
		t.Fatal("later queue generations with identical content must have distinct idempotency keys")
	}
	if emailIdempotencyKey(message) != emailIdempotencyKey(message, "") {
		t.Fatal("empty scope must preserve the legacy content-only idempotency key")
	}
}
