package emailoutbox

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	pollTimeout          = 5 * time.Second
	deliveryTimeout      = 20 * time.Second
	leaseDuration        = 2 * time.Minute
	maxAttempts          = 12
	maxBackoff           = 6 * time.Hour
	maxPayloadBytes      = 256 * 1024
	maintenanceInterval  = 6 * time.Hour
	maintenanceRetry     = 10 * time.Minute
	sentPayloadRetention = 30 * 24 * time.Hour
	deadLetterRetention  = 90 * 24 * time.Hour
	maintenanceBatchSize = 500
)

var idleBackoff = []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second, 30 * time.Second}

type Config struct {
	EncryptionKey      string
	ResendAPIKey       string
	GmailUser          string
	GoogleClientID     string
	GoogleClientSecret string
	GoogleRefreshToken string
	SMTPHost           string
	SMTPPort           string
	SMTPUser           string
	SMTPPassword       string
	SMTPFromEmail      string
	SMTPFromName       string
	SMTPRequireTLS     bool
	HTTPClient         *http.Client
}

type Message struct {
	To      string `json:"to"`
	Subject string `json:"subject"`
	HTML    string `json:"html"`
	Text    string `json:"text"`
}

type email = Message

type item struct {
	ID             string
	IdempotencyKey string
	Payload        []byte
	Attempts       int
}

type Worker struct {
	db                *sql.DB
	logger            *slog.Logger
	key               []byte
	config            Config
	httpClient        *http.Client
	workerID          string
	gmailMu           sync.Mutex
	gmailToken        string
	gmailTokenExpires time.Time
}

func New(db *sql.DB, logger *slog.Logger, config Config) (*Worker, error) {
	key, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(strings.TrimSpace(config.EncryptionKey), "="))
	if err != nil || len(key) != 32 {
		return nil, errors.New("EMAIL_OUTBOX_ENCRYPTION_KEY must be base64url-encoded 32-byte key")
	}
	if !config.ProviderConfigured() {
		return nil, errors.New("email outbox requires Gmail OAuth, Resend, or SMTP provider configuration")
	}
	if logger == nil {
		logger = slog.Default()
	}
	httpClient := config.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: deliveryTimeout, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	}
	return &Worker{db: db, logger: logger, key: key, config: config, httpClient: httpClient, workerID: fmt.Sprintf("go-email-%d", time.Now().UnixNano())}, nil
}

// ProviderConfigured reports whether at least one complete email transport is configured.
func (c Config) ProviderConfigured() bool {
	return (strings.TrimSpace(c.GmailUser) != "" && strings.TrimSpace(c.GoogleClientID) != "" && strings.TrimSpace(c.GoogleClientSecret) != "" && strings.TrimSpace(c.GoogleRefreshToken) != "") ||
		(strings.TrimSpace(c.ResendAPIKey) != "" && strings.TrimSpace(c.SMTPFromEmail) != "") ||
		(strings.TrimSpace(c.SMTPHost) != "" && strings.TrimSpace(c.SMTPUser) != "" && strings.TrimSpace(c.SMTPPassword) != "" && strings.TrimSpace(c.SMTPFromEmail) != "")
}

func emailIdempotencyKey(message Message, scopes ...string) string {
	hash := sha256.New()
	_, _ = hash.Write([]byte(strings.ToLower(strings.TrimSpace(message.To))))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(message.Subject))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(message.HTML))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(message.Text))
	if len(scopes) > 0 {
		scope := strings.TrimSpace(scopes[0])
		if scope != "" {
			_, _ = hash.Write([]byte("\x00scope:"))
			_, _ = hash.Write([]byte(scope))
		}
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// Enqueue stores a provider-neutral email envelope encrypted with AES-256-GCM.
// Optional queue-generation scope is used by notification digests so identical
// content from a later scheduled event is not suppressed forever. Node uses the
// same scoped hash for its Express fallback adapter.
func (w *Worker) Enqueue(ctx context.Context, message Message, scopes ...string) error {
	if w == nil || w.db == nil || len(w.key) != 32 {
		return errors.New("email outbox is not initialized")
	}
	if err := validateEmail(message); err != nil {
		return err
	}
	plain, err := json.Marshal(message)
	if err != nil {
		return fmt.Errorf("encode email message: %w", err)
	}
	if len(plain) > maxPayloadBytes {
		return errors.New("email payload exceeds delivery limits")
	}
	idempotencyKey := emailIdempotencyKey(message, scopes...)

	block, err := aes.NewCipher(w.key)
	if err != nil {
		return fmt.Errorf("initialize email encryption: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return fmt.Errorf("initialize email encryption: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("generate email encryption nonce: %w", err)
	}
	sealed := gcm.Seal(nil, nonce, plain, []byte(idempotencyKey))
	payload := append(nonce, sealed...)
	idBytes := make([]byte, 16)
	if _, err := rand.Read(idBytes); err != nil {
		return fmt.Errorf("generate email outbox id: %w", err)
	}
	id := "go_email_" + hex.EncodeToString(idBytes)
	_, err = w.db.ExecContext(ctx, `
		INSERT INTO "email_outbox" ("id", "idempotencyKey", "payload", "status", "createdAt")
		VALUES ($1, $2, $3, 'PENDING', NOW())
		ON CONFLICT ("idempotencyKey") DO NOTHING
	`, id, idempotencyKey, payload)
	if err != nil {
		return fmt.Errorf("persist encrypted email outbox message: %w", err)
	}
	return nil
}

func (w *Worker) CheckReady(ctx context.Context) error {
	if w.db == nil {
		return errors.New("email outbox database is required")
	}
	var ready bool
	err := w.db.QueryRowContext(ctx, `SELECT to_regclass('email_outbox') IS NOT NULL`).Scan(&ready)
	if err != nil {
		return fmt.Errorf("check email outbox schema: %w", err)
	}
	if !ready {
		return errors.New("email_outbox table is missing")
	}
	return nil
}

func (w *Worker) Run(ctx context.Context) error {
	if err := w.CheckReady(ctx); err != nil {
		return err
	}
	w.logger.Info("Go email outbox worker started", "workerId", w.workerID)
	idle := 0
	nextMaintenance := time.Time{}
	for ctx.Err() == nil {
		if nextMaintenance.IsZero() || !time.Now().Before(nextMaintenance) {
			maintenanceCtx, maintenanceCancel := context.WithTimeout(ctx, 10*time.Second)
			err := w.maintain(maintenanceCtx)
			maintenanceCancel()
			if err != nil && ctx.Err() == nil {
				w.logger.Warn("email outbox maintenance failed", "error", err)
				nextMaintenance = time.Now().Add(maintenanceRetry)
			} else {
				nextMaintenance = time.Now().Add(maintenanceInterval)
			}
		}
		pollCtx, cancel := context.WithTimeout(ctx, pollTimeout)
		job, err := w.claim(pollCtx)
		cancel()
		if err != nil {
			w.logger.Error("email outbox claim failed", "error", err)
			idle++
		} else if job != nil {
			idle = 0
			w.process(ctx, job)
			continue
		} else {
			idle++
		}
		index := idle - 1
		if index < 0 {
			index = 0
		}
		if index >= len(idleBackoff) {
			index = len(idleBackoff) - 1
		}
		timer := time.NewTimer(idleBackoff[index])
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
	w.logger.Info("Go email outbox worker stopped", "workerId", w.workerID)
	return nil
}

func (w *Worker) claim(ctx context.Context) (*item, error) {
	var job item
	err := w.db.QueryRowContext(ctx, `
		WITH candidate AS (
			SELECT "id" FROM "email_outbox"
			WHERE "status" = 'PENDING' AND "availableAt" <= NOW()
			  AND "attempts" < $1
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($2 * INTERVAL '1 second'))
			ORDER BY "createdAt" ASC
			LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE "email_outbox" AS email
		SET "lockedAt" = NOW(), "lockedBy" = $3, "attempts" = email."attempts" + 1
		FROM candidate WHERE email."id" = candidate."id"
		RETURNING email."id", email."idempotencyKey", email."payload", email."attempts"
	`, maxAttempts, int(leaseDuration.Seconds()), w.workerID).Scan(&job.ID, &job.IdempotencyKey, &job.Payload, &job.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &job, nil
}

func (w *Worker) process(parent context.Context, job *item) {
	ctx, cancel := context.WithTimeout(parent, deliveryTimeout)
	defer cancel()
	message, err := w.decrypt(job.IdempotencyKey, job.Payload)
	if err == nil {
		err = validateEmail(message)
	}
	if err == nil {
		err = w.send(ctx, job.IdempotencyKey, message)
	}
	if err != nil {
		w.retry(job, err)
		return
	}
	result, err := w.db.ExecContext(ctx, `
		UPDATE "email_outbox" SET "status" = 'SENT', "sentAt" = NOW(),
			"payload" = ''::bytea, "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = NULL
		WHERE "id" = $1 AND "status" = 'PENDING' AND "lockedBy" = $2
	`, job.ID, w.workerID)
	if err != nil {
		w.logger.Error("email accepted but outbox acknowledgement failed; retry may duplicate", "jobId", job.ID, "error", err)
		return
	}
	if count, _ := result.RowsAffected(); count != 1 {
		w.logger.Warn("email outbox lease lost after delivery", "jobId", job.ID)
	}
}

func (w *Worker) retry(job *item, cause error) {
	message := cause.Error()
	if len(message) > 900 {
		message = message[:900]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if job.Attempts >= maxAttempts {
		_, err := w.db.ExecContext(ctx, `UPDATE "email_outbox" SET "status" = 'DEAD', "deadLetterAt" = NOW(), "lastError" = $3, "lockedAt" = NULL, "lockedBy" = NULL WHERE "id" = $1 AND "lockedBy" = $2`, job.ID, w.workerID, message)
		if err != nil {
			w.logger.Error("could not dead-letter email job", "jobId", job.ID, "error", err)
		} else {
			w.logger.Error("email job moved to dead letter", "jobId", job.ID, "attempts", job.Attempts)
		}
		return
	}
	delay := time.Second * time.Duration(1<<min(job.Attempts, 14))
	if delay > maxBackoff {
		delay = maxBackoff
	}
	_, err := w.db.ExecContext(ctx, `UPDATE "email_outbox" SET "availableAt" = NOW() + ($3 * INTERVAL '1 second'), "lastError" = $4, "lockedAt" = NULL, "lockedBy" = NULL WHERE "id" = $1 AND "lockedBy" = $2 AND "status" = 'PENDING'`, job.ID, w.workerID, int(delay.Seconds()), message)
	if err != nil {
		w.logger.Error("could not schedule email retry", "jobId", job.ID, "error", err)
		return
	}
	w.logger.Warn("email delivery failed; retry scheduled", "jobId", job.ID, "attempt", job.Attempts, "retryAfterSeconds", int(delay.Seconds()))
}

// maintain bounds retained message data and prevents jobs abandoned during the
// final delivery attempt from remaining permanently pending. Sent payloads are
// erased after delivery; dead letters retain their encrypted payload for 90 days.
func (w *Worker) maintain(ctx context.Context) error {
	if _, err := w.db.ExecContext(ctx, `
		UPDATE "email_outbox"
		SET "status" = 'DEAD', "deadLetterAt" = NOW(),
		    "lastError" = COALESCE("lastError", 'worker lease expired after maximum attempts'),
		    "lockedAt" = NULL, "lockedBy" = NULL
		WHERE "status" = 'PENDING' AND "attempts" >= $1
		  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($2 * INTERVAL '1 second'))
	`, maxAttempts, int(leaseDuration.Seconds())); err != nil {
		return fmt.Errorf("dead-letter exhausted email leases: %w", err)
	}
	if _, err := w.db.ExecContext(ctx, `
		UPDATE "email_outbox" SET "payload" = ''::bytea
		WHERE "status" = 'SENT' AND "sentAt" < NOW() - ($1 * INTERVAL '1 second')
		  AND octet_length("payload") > 0
	`, int(sentPayloadRetention.Seconds())); err != nil {
		return fmt.Errorf("erase retained sent email payloads: %w", err)
	}
	for batch := 0; batch < 10; batch++ {
		result, err := w.db.ExecContext(ctx, `
			WITH doomed AS (
				SELECT "id" FROM "email_outbox"
				WHERE "status" = 'DEAD' AND "deadLetterAt" < NOW() - ($1 * INTERVAL '1 second')
				ORDER BY "deadLetterAt" ASC, "id" ASC
				LIMIT $2 FOR UPDATE SKIP LOCKED
			)
			DELETE FROM "email_outbox" e USING doomed WHERE e."id" = doomed."id"
		`, int(deadLetterRetention.Seconds()), maintenanceBatchSize)
		if err != nil {
			return fmt.Errorf("prune expired email dead letters: %w", err)
		}
		deleted, _ := result.RowsAffected()
		if deleted < maintenanceBatchSize {
			break
		}
	}
	return nil
}

func (w *Worker) decrypt(idempotencyKey string, encrypted []byte) (email, error) {
	var message email
	if len(encrypted) < 12+16 || len(encrypted) > maxPayloadBytes {
		return message, errors.New("email outbox encrypted payload has invalid size")
	}
	block, err := aes.NewCipher(w.key)
	if err != nil {
		return message, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return message, err
	}
	plain, err := gcm.Open(nil, encrypted[:12], encrypted[12:], []byte(idempotencyKey))
	if err != nil {
		return message, errors.New("email outbox payload authentication failed")
	}
	if err := json.Unmarshal(plain, &message); err != nil {
		return message, errors.New("email outbox payload is malformed")
	}
	return message, nil
}

func validateEmail(message email) error {
	if len(message.To) > 320 || len(message.Subject) > 500 || len(message.HTML) > 200000 || len(message.Text) > 50000 {
		return errors.New("email payload exceeds delivery limits")
	}
	address, err := mail.ParseAddress(message.To)
	if err != nil || address.Address == "" {
		return errors.New("email recipient is invalid")
	}
	if strings.TrimSpace(message.Subject) == "" {
		return errors.New("email subject is empty")
	}
	if strings.ContainsAny(message.Subject, "\r\n") {
		return errors.New("email subject contains forbidden header line breaks")
	}
	return nil
}

func (w *Worker) send(ctx context.Context, idempotencyKey string, message email) error {
	if strings.TrimSpace(w.config.GmailUser) != "" &&
		strings.TrimSpace(w.config.GoogleClientID) != "" &&
		strings.TrimSpace(w.config.GoogleClientSecret) != "" &&
		strings.TrimSpace(w.config.GoogleRefreshToken) != "" {
		return w.sendGmail(ctx, message)
	}
	if w.config.ResendAPIKey != "" {
		return w.sendResend(ctx, idempotencyKey, message)
	}
	return w.sendSMTP(ctx, message)
}

func (w *Worker) fromHeader() string {
	name := strings.TrimSpace(w.config.SMTPFromName)
	address := strings.TrimSpace(w.config.SMTPFromEmail)
	if address == "" {
		address = strings.TrimSpace(w.config.GmailUser)
	}
	if name == "" {
		return address
	}
	return (&mail.Address{Name: name, Address: address}).String()
}

func (w *Worker) sendResend(ctx context.Context, idempotencyKey string, message email) error {
	body, err := json.Marshal(map[string]any{"from": w.fromHeader(), "to": []string{message.To}, "subject": message.Subject, "html": message.HTML, "text": message.Text})
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.resend.com/emails", bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+w.config.ResendAPIKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", idempotencyKey)
	response, err := w.httpClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	responseBody, _ := io.ReadAll(io.LimitReader(response.Body, 2048))
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		return nil
	}
	if response.StatusCode >= 400 && response.StatusCode < 500 && response.StatusCode != http.StatusTooManyRequests {
		return fmt.Errorf("Resend rejected email with HTTP %d: %s", response.StatusCode, safeProviderBody(responseBody))
	}
	return fmt.Errorf("Resend temporary failure HTTP %d", response.StatusCode)
}

func (w *Worker) gmailAccessToken(ctx context.Context, forceRefresh bool) (string, error) {
	w.gmailMu.Lock()
	defer w.gmailMu.Unlock()
	if !forceRefresh && w.gmailToken != "" && time.Until(w.gmailTokenExpires) > 5*time.Minute {
		return w.gmailToken, nil
	}
	form := url.Values{"client_id": {w.config.GoogleClientID}, "client_secret": {w.config.GoogleClientSecret}, "refresh_token": {w.config.GoogleRefreshToken}, "grant_type": {"refresh_token"}}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := w.httpClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	var result struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Errorf("Gmail token refresh failed HTTP %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&result); err != nil {
		return "", err
	}
	if result.AccessToken == "" || result.ExpiresIn <= 0 {
		return "", errors.New("Gmail token response is invalid")
	}
	w.gmailToken = result.AccessToken
	w.gmailTokenExpires = time.Now().Add(time.Duration(result.ExpiresIn) * time.Second)
	return w.gmailToken, nil
}

func (w *Worker) sendGmail(ctx context.Context, message email) error {
	for attempt := 0; attempt < 2; attempt++ {
		token, err := w.gmailAccessToken(ctx, attempt > 0)
		if err != nil {
			return err
		}
		raw := base64.RawURLEncoding.EncodeToString([]byte(buildMIME(w.fromHeader(), message)))
		body, _ := json.Marshal(map[string]string{"raw": raw})
		endpoint := "https://gmail.googleapis.com/gmail/v1/users/" + url.PathEscape(w.config.GmailUser) + "/messages/send"
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
		if err != nil {
			return err
		}
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("Content-Type", "application/json")
		response, err := w.httpClient.Do(request)
		if err != nil {
			return err
		}
		response.Body.Close()
		if response.StatusCode >= 200 && response.StatusCode < 300 {
			return nil
		}
		if response.StatusCode == http.StatusUnauthorized && attempt == 0 {
			continue
		}
		if response.StatusCode >= 400 && response.StatusCode < 500 && response.StatusCode != http.StatusTooManyRequests {
			return fmt.Errorf("Gmail rejected email with HTTP %d", response.StatusCode)
		}
		return fmt.Errorf("Gmail temporary failure HTTP %d", response.StatusCode)
	}
	return errors.New("Gmail authentication retry exhausted")
}

func buildMIME(from string, message email) string {
	boundary := fmt.Sprintf("marketplat-%x", sha256.Sum256([]byte(message.To+message.Subject+message.Text)))[:40]
	textPart := base64.StdEncoding.EncodeToString([]byte(message.Text))
	htmlPart := base64.StdEncoding.EncodeToString([]byte(message.HTML))
	return "From: " + from + "\r\nTo: " + message.To + "\r\nSubject: " + encodeHeader(message.Subject) + "\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"" + boundary + "\"\r\n\r\n" +
		"--" + boundary + "\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" + textPart + "\r\n" +
		"--" + boundary + "\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" + htmlPart + "\r\n--" + boundary + "--\r\n"
}

func encodeHeader(value string) string {
	for _, r := range value {
		if r > 127 {
			return "=?UTF-8?B?" + base64.StdEncoding.EncodeToString([]byte(value)) + "?="
		}
	}
	return value
}

func (w *Worker) sendSMTP(ctx context.Context, message email) error {
	host := strings.TrimSpace(w.config.SMTPHost)
	port := strings.TrimSpace(w.config.SMTPPort)
	if port == "" {
		port = "587"
	}
	address := net.JoinHostPort(host, port)
	dialer := &net.Dialer{Timeout: 8 * time.Second}
	var conn net.Conn
	var err error
	if w.config.SMTPRequireTLS {
		conn, err = tls.DialWithDialer(dialer, "tcp", address, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", address)
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(deliveryTimeout))
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer client.Close()
	if !w.config.SMTPRequireTLS {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}); err != nil {
				return err
			}
		} else {
			return errors.New("SMTP server does not offer STARTTLS; refusing to send credentials over cleartext")
		}
	}
	if err := client.Auth(smtp.PlainAuth("", w.config.SMTPUser, w.config.SMTPPassword, host)); err != nil {
		return err
	}
	from, err := mail.ParseAddress(w.config.SMTPFromEmail)
	if err != nil {
		return err
	}
	to, err := mail.ParseAddress(message.To)
	if err != nil {
		return err
	}
	if err := client.Mail(from.Address); err != nil {
		return err
	}
	if err := client.Rcpt(to.Address); err != nil {
		return err
	}
	writer, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := io.WriteString(writer, buildMIME(w.fromHeader(), message)); err != nil {
		_ = writer.Close()
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	return client.Quit()
}

func safeProviderBody(body []byte) string {
	return strings.ReplaceAll(strings.TrimSpace(string(body)), "\n", " ")[:min(len(strings.TrimSpace(string(body))), 300)]
}
