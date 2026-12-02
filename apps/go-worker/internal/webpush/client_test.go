package webpush

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestEncryptPayloadRoundTrip(t *testing.T) {
	receiver, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := make([]byte, 16)
	if _, err := rand.Read(auth); err != nil {
		t.Fatal(err)
	}
	message := []byte(`{"title":"مرحبا","body":"اختبار Web Push"}`)
	body, err := encryptPayload(receiver.PublicKey().Bytes(), auth, message)
	if err != nil {
		t.Fatal(err)
	}
	if len(body) < 16+4+1+65+16 {
		t.Fatalf("encrypted record too short: %d", len(body))
	}
	if got := binary.BigEndian.Uint32(body[16:20]); got != 4096 {
		t.Fatalf("record size = %d, want 4096", got)
	}
	keyLen := int(body[20])
	if keyLen != 65 {
		t.Fatalf("server public key length = %d", keyLen)
	}
	serverPublic := body[21 : 21+keyLen]
	ciphertext := body[21+keyLen:]
	serverKey, err := ecdh.P256().NewPublicKey(serverPublic)
	if err != nil {
		t.Fatal(err)
	}
	shared, err := receiver.ECDH(serverKey)
	if err != nil {
		t.Fatal(err)
	}
	info := append([]byte("WebPush: info\x00"), receiver.PublicKey().Bytes()...)
	info = append(info, serverPublic...)
	ikm := hkdfExtract(auth, shared)
	ikm = hkdfExpand(ikm, info, 32)
	prk := hkdfExtract(body[:16], ikm)
	key := hkdfExpand(prk, []byte(contentKeyInfo), 16)
	nonce := hkdfExpand(prk, []byte(nonceInfo), 12)
	block, err := newAES(key)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := block.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		t.Fatalf("decrypt RFC 8291 record: %v", err)
	}
	if len(plain) != len(message)+1 || plain[len(plain)-1] != 0x02 {
		t.Fatalf("invalid plaintext record delimiter: %x", plain)
	}
	if string(plain[:len(plain)-1]) != string(message) {
		t.Fatalf("round trip payload mismatch")
	}
}

func TestSendBuildsVAPIDAndEncryptedRequest(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	privateBytes := make([]byte, 32)
	private.D.FillBytes(privateBytes)
	publicBytes := elliptic.Marshal(elliptic.P256(), private.X, private.Y)
	var captured bool
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured = true
		if r.Method != http.MethodPost {
			t.Errorf("method = %s", r.Method)
		}
		if r.Header.Get("Content-Encoding") != "aes128gcm" {
			t.Errorf("Content-Encoding = %q", r.Header.Get("Content-Encoding"))
		}
		if r.Header.Get("TTL") != "10800" {
			t.Errorf("TTL = %q", r.Header.Get("TTL"))
		}
		if r.Header.Get("Urgency") != "high" {
			t.Errorf("Urgency = %q", r.Header.Get("Urgency"))
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") {
			t.Errorf("missing VAPID Authorization")
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") || !strings.Contains(r.Header.Get("Authorization"), ", k=") {
			t.Errorf("malformed VAPID Authorization")
		}
		if _, err := io.ReadAll(r.Body); err != nil {
			t.Error(err)
		}
		w.WriteHeader(http.StatusCreated)
	}))
	defer server.Close()
	client, err := New(Config{
		PublicKey:  base64.RawURLEncoding.EncodeToString(publicBytes),
		PrivateKey: base64.RawURLEncoding.EncodeToString(privateBytes),
		Subject:    "mailto:admin@example.com",
		HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	ua, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := make([]byte, 16)
	if _, err := rand.Read(auth); err != nil {
		t.Fatal(err)
	}
	outcome := client.Send(context.Background(), Subscription{
		Endpoint: server.URL,
		P256DH:   base64.RawURLEncoding.EncodeToString(ua.PublicKey().Bytes()),
		Auth:     base64.RawURLEncoding.EncodeToString(auth),
	}, []byte(`{"title":"test"}`), 3*time.Hour, true, "topic-123")
	if outcome != OutcomeSent {
		t.Fatalf("outcome = %q", outcome)
	}
	if !captured {
		t.Fatal("push provider was not called")
	}
}

func TestNewRejectsMismatchedVAPIDKeys(t *testing.T) {
	privateA, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	privateB, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	privateBytes := make([]byte, 32)
	privateA.D.FillBytes(privateBytes)
	publicBytes := elliptic.Marshal(elliptic.P256(), privateB.X, privateB.Y)
	_, err := New(Config{PublicKey: base64.RawURLEncoding.EncodeToString(publicBytes), PrivateKey: base64.RawURLEncoding.EncodeToString(privateBytes), Subject: "mailto:admin@example.com"})
	if err == nil {
		t.Fatal("expected mismatched key error")
	}
}

func TestHTTPStatusMapping(t *testing.T) {
	for _, tc := range []struct {
		status int
		want   Outcome
	}{
		{201, OutcomeSent}, {404, OutcomeGone}, {410, OutcomeGone}, {429, OutcomeTransient}, {503, OutcomeTransient}, {400, OutcomeFailed},
	} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			private, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
			privateBytes := make([]byte, 32)
			private.D.FillBytes(privateBytes)
			publicBytes := elliptic.Marshal(elliptic.P256(), private.X, private.Y)
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.status) }))
			defer server.Close()
			client, err := New(Config{PublicKey: base64.RawURLEncoding.EncodeToString(publicBytes), PrivateKey: base64.RawURLEncoding.EncodeToString(privateBytes), Subject: "mailto:admin@example.com", HTTPClient: server.Client()})
			if err != nil {
				t.Fatal(err)
			}
			ua, _ := ecdh.P256().GenerateKey(rand.Reader)
			auth := make([]byte, 16)
			_, _ = rand.Read(auth)
			got := client.Send(context.Background(), Subscription{Endpoint: server.URL, P256DH: base64.RawURLEncoding.EncodeToString(ua.PublicKey().Bytes()), Auth: base64.RawURLEncoding.EncodeToString(auth)}, []byte(`{"x":1}`), time.Hour, false, "")
			if got != tc.want {
				t.Fatalf("outcome = %q, want %q", got, tc.want)
			}
		})
	}
}

// keep crypto package imports local to tests while exercising exact AES-GCM semantics.
func newAES(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
