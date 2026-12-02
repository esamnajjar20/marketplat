package webpush

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	contentKeyInfo = "Content-Encoding: aes128gcm\x00"
	nonceInfo      = "Content-Encoding: nonce\x00"
	maxPayloadSize = 3800 // RFC 8291 record size leaves room for headers and delimiter.
)

type Config struct {
	PublicKey  string
	PrivateKey string
	Subject    string
	HTTPClient *http.Client
}

type Client struct {
	publicKey  []byte
	privateKey *ecdsa.PrivateKey
	subject    string
	httpClient *http.Client
}

type Subscription struct {
	Endpoint string
	P256DH   string
	Auth     string
}

type Outcome string

const (
	OutcomeSent      Outcome = "sent"
	OutcomeGone      Outcome = "gone"
	OutcomeTransient Outcome = "transient"
	OutcomeFailed    Outcome = "failed"
)

func New(config Config) (*Client, error) {
	publicBytes, err := decodeBase64URL(config.PublicKey)
	if err != nil || len(publicBytes) != 65 || publicBytes[0] != 4 {
		return nil, errors.New("VAPID public key must be a base64url-encoded uncompressed P-256 point")
	}
	privateBytes, err := decodeBase64URL(config.PrivateKey)
	if err != nil || len(privateBytes) != 32 {
		return nil, errors.New("VAPID private key must be a base64url-encoded 32-byte P-256 scalar")
	}
	d := new(big.Int).SetBytes(privateBytes)
	if d.Sign() <= 0 || d.Cmp(elliptic.P256().Params().N) >= 0 {
		return nil, errors.New("VAPID private key scalar is outside the P-256 range")
	}
	x, y := elliptic.P256().ScalarBaseMult(privateBytes)
	private := &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, D: d}
	if !private.Curve.IsOnCurve(private.X, private.Y) {
		return nil, errors.New("VAPID private key is not a valid P-256 scalar")
	}
	derived := elliptic.Marshal(elliptic.P256(), x, y)
	if !bytes.Equal(derived, publicBytes) {
		return nil, errors.New("VAPID public and private keys do not match")
	}
	subject := strings.TrimSpace(config.Subject)
	if !(strings.HasPrefix(subject, "mailto:") || strings.HasPrefix(subject, "https://")) {
		return nil, errors.New("VAPID subject must be a mailto: or https: URL")
	}
	client := config.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	}
	return &Client{publicKey: publicBytes, privateKey: private, subject: subject, httpClient: client}, nil
}

// Send encrypts an RFC 8291 aes128gcm record and authenticates the request
// with an RFC 8292 VAPID ES256 token. No subscription secrets are logged.
func (c *Client) Send(ctx context.Context, subscription Subscription, payload []byte, ttl time.Duration, urgent bool, topic string) Outcome {
	if c == nil || c.privateKey == nil || len(payload) == 0 || len(payload) > maxPayloadSize {
		return OutcomeFailed
	}
	endpoint, err := url.Parse(strings.TrimSpace(subscription.Endpoint))
	if err != nil || endpoint.Scheme != "https" || endpoint.Host == "" || endpoint.User != nil {
		return OutcomeFailed
	}
	uaPublic, err := decodeBase64URL(subscription.P256DH)
	if err != nil || len(uaPublic) != 65 || uaPublic[0] != 4 {
		return OutcomeFailed
	}
	authSecret, err := decodeBase64URL(subscription.Auth)
	if err != nil || len(authSecret) != 16 {
		return OutcomeFailed
	}
	body, err := encryptPayload(uaPublic, authSecret, payload)
	if err != nil {
		return OutcomeFailed
	}
	token, err := c.vapidToken(endpoint)
	if err != nil {
		return OutcomeFailed
	}
	if ttl < 0 {
		ttl = 0
	}
	if ttl > 24*time.Hour {
		ttl = 24 * time.Hour
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return OutcomeFailed
	}
	request.Header.Set("Authorization", "vapid t="+token+", k="+base64.RawURLEncoding.EncodeToString(c.publicKey))
	request.Header.Set("Content-Encoding", "aes128gcm")
	request.Header.Set("Content-Type", "application/octet-stream")
	request.Header.Set("TTL", fmt.Sprintf("%d", int64(ttl.Seconds())))
	request.Header.Set("Urgency", map[bool]string{true: "high", false: "normal"}[urgent])
	if topic != "" {
		request.Header.Set("Topic", topic)
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return OutcomeTransient
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1024))
	switch {
	case response.StatusCode >= 200 && response.StatusCode < 300:
		return OutcomeSent
	case response.StatusCode == http.StatusGone || response.StatusCode == http.StatusNotFound:
		return OutcomeGone
	case response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500:
		return OutcomeTransient
	default:
		return OutcomeFailed
	}
}

func (c *Client) vapidToken(endpoint *url.URL) (string, error) {
	audience := endpoint.Scheme + "://" + endpoint.Host
	header, _ := json.Marshal(map[string]string{"typ": "JWT", "alg": "ES256"})
	claims, err := json.Marshal(map[string]any{"aud": audience, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": c.subject})
	if err != nil {
		return "", err
	}
	unsigned := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(unsigned))
	r, s, err := ecdsa.Sign(rand.Reader, c.privateKey, digest[:])
	if err != nil {
		return "", err
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(signature), nil
}

func encryptPayload(uaPublic, authSecret, payload []byte) ([]byte, error) {
	receiver, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, fmt.Errorf("invalid subscription P-256 key: %w", err)
	}
	ephemeral, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	shared, err := ephemeral.ECDH(receiver)
	if err != nil {
		return nil, err
	}
	serverPublic := ephemeral.PublicKey().Bytes()
	keyInfo := append([]byte("WebPush: info\x00"), uaPublic...)
	keyInfo = append(keyInfo, serverPublic...)
	ikm := hkdf(authSecret, shared, keyInfo, 32)
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	prk := hkdfExtract(salt, ikm)
	contentKey := hkdfExpand(prk, []byte(contentKeyInfo), 16)
	nonce := hkdfExpand(prk, []byte(nonceInfo), 12)
	block, err := aes.NewCipher(contentKey)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain := make([]byte, len(payload)+1)
	copy(plain, payload)
	plain[len(payload)] = 0x02
	ciphertext := aead.Seal(nil, nonce, plain, nil)
	body := make([]byte, 0, 16+4+1+len(serverPublic)+len(ciphertext))
	body = append(body, salt...)
	var recordSize [4]byte
	binary.BigEndian.PutUint32(recordSize[:], 4096)
	body = append(body, recordSize[:]...)
	body = append(body, byte(len(serverPublic)))
	body = append(body, serverPublic...)
	body = append(body, ciphertext...)
	return body, nil
}

func hkdf(salt, inputKey, info []byte, length int) []byte {
	return hkdfExpand(hkdfExtract(salt, inputKey), info, length)
}

func hkdfExtract(salt, inputKey []byte) []byte {
	mac := hmac.New(sha256.New, salt)
	_, _ = mac.Write(inputKey)
	return mac.Sum(nil)
}

func hkdfExpand(prk, info []byte, length int) []byte {
	var output, previous []byte
	for counter := byte(1); len(output) < length; counter++ {
		mac := hmac.New(sha256.New, prk)
		_, _ = mac.Write(previous)
		_, _ = mac.Write(info)
		_, _ = mac.Write([]byte{counter})
		previous = mac.Sum(nil)
		output = append(output, previous...)
	}
	return output[:length]
}

func decodeBase64URL(value string) ([]byte, error) {
	value = strings.TrimSpace(value)
	decoded, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(value, "="))
	if err == nil {
		return decoded, nil
	}
	return base64.URLEncoding.DecodeString(value)
}
