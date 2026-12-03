package notificationqueue

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"strings"
	"time"
	_ "time/tzdata"

	"marketplat/apps/go-worker/internal/emailoutbox"
)

const (
	emailFallbackLookback = 24 * time.Hour
	emailFallbackMaxItems = 5
	emailFallbackMaxDelay = 2
)

type emailFallbackUser struct {
	Email                   sql.NullString
	EmailVerified           bool
	IsActive                bool
	NotificationPreferences []byte
}

type digestItem struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

type digestSummary struct {
	Subject string
	Shown   []digestItem
	More    int
}

func userWantsEmailFallback(raw []byte) bool {
	var preferences map[string]any
	if len(raw) == 0 || json.Unmarshal(raw, &preferences) != nil {
		return false
	}
	wants, _ := preferences["emailFallback"].(bool)
	return wants
}

func summarizeEmailDigest(items []digestItem, total int) digestSummary {
	if len(items) > emailFallbackMaxItems {
		items = items[:emailFallbackMaxItems]
	}
	if total < len(items) {
		total = len(items)
	}
	subject := "لديك إشعارات غير مقروءة — سوق غزة"
	if total <= 1 && len(items) > 0 {
		subject = items[0].Title + " — سوق غزة"
	} else if total > 1 {
		subject = fmt.Sprintf("لديك %d إشعارات غير مقروءة — سوق غزة", total)
	}
	return digestSummary{Subject: subject, Shown: items, More: max(0, total-len(items))}
}

func buildNotificationDigestEmail(frontendURL, to string, summary digestSummary) emailoutbox.Message {
	frontendURL = strings.TrimRight(strings.TrimSpace(frontendURL), "/")
	inboxURL := frontendURL + "/notifications"
	settingsURL := frontendURL + "/settings?tab=notifications"
	var rows strings.Builder
	textLines := make([]string, 0, len(summary.Shown)+7)
	for _, item := range summary.Shown {
		rows.WriteString(`<li style="margin:0 0 12px;"><strong>`)
		rows.WriteString(html.EscapeString(item.Title))
		rows.WriteString(`</strong><br><span style="color:#444;">`)
		rows.WriteString(html.EscapeString(item.Body))
		rows.WriteString(`</span></li>`)
		textLines = append(textLines, "• "+item.Title+": "+item.Body)
	}
	moreLine := ""
	if summary.More > 0 {
		moreLine = fmt.Sprintf("و%d إشعارات أخرى غير مقروءة.", summary.More)
	}
	textParts := []string{"لديك إشعارات لم تقرأها في سوق غزة:", ""}
	textParts = append(textParts, textLines...)
	if moreLine != "" {
		textParts = append(textParts, "", moreLine)
	}
	textParts = append(textParts, "", "افتح إشعاراتك: "+inboxURL, "", "لإيقاف هذه الرسائل: "+settingsURL)
	textBody := strings.Join(textParts, "\n")

	// Keep this template byte-for-byte aligned with emailService.ts. Besides
	// preserving the current user-facing email, that makes the outbox content
	// hash identical if an old API worker and a new Go worker overlap briefly
	// during a rolling deployment.
	htmlBody := fmt.Sprintf(`
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1a1a1a;">
        <h2 style="margin-bottom: 16px;">لديك إشعارات لم تقرأها</h2>
        <ul style="padding:0 20px 0 0; margin:0 0 16px;">%s</ul>
        %s
        <p style="margin: 24px 0;">
          <a href="%s"
             style="background:#16a34a;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;display:inline-block;">
            فتح الإشعارات
          </a>
        </p>
        <p style="color:#666;font-size:12px;">وصلتك هذه الرسالة لأنك فعّلت «التنبيه بالبريد عند عدم القراءة». يمكنك إيقافها من <a href="%s">إعدادات الإشعارات</a>.</p>
      </div>
    `,
		rows.String(),
		func() string {
			if summary.More == 0 {
				return ""
			}
			return `<p style="color:#666;font-size:14px;">` + html.EscapeString(moreLine) + `</p>`
		}(),
		html.EscapeString(inboxURL),
		html.EscapeString(settingsURL),
	)

	return emailoutbox.Message{To: to, Subject: summary.Subject, HTML: htmlBody, Text: textBody}
}

func randomClaimToken() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate email fallback claim token: %w", err)
	}
	return hex.EncodeToString(raw[:]), nil
}

func (w *Worker) processEmailFallbackNative(ctx context.Context, j job, deferrals int) error {
	if w.emailOutbox == nil {
		return w.retry(ctx, j, errors.New("native email fallback requires the Go email outbox"))
	}
	var user emailFallbackUser
	err := w.db.QueryRowContext(ctx, `
		SELECT "email", "emailVerified", "isActive", "notificationPreferences"
		FROM "users" WHERE "id" = $1
	`, j.userID).Scan(&user.Email, &user.EmailVerified, &user.IsActive, &user.NotificationPreferences)
	if errors.Is(err, sql.ErrNoRows) {
		return w.completeEmailFallback(ctx, j)
	}
	if err != nil {
		return w.retry(ctx, j, fmt.Errorf("read email fallback user: %w", err))
	}
	if !user.IsActive || !user.EmailVerified || !user.Email.Valid || strings.TrimSpace(user.Email.String) == "" || !userWantsEmailFallback(user.NotificationPreferences) {
		return w.completeEmailFallback(ctx, j)
	}

	var preferences map[string]any
	if err := json.Unmarshal(user.NotificationPreferences, &preferences); err != nil {
		preferences = map[string]any{}
	}
	quiet := evaluateQuietHours(preferences, false)
	if quiet.Blocked {
		if deferrals >= emailFallbackMaxDelay {
			return w.completeEmailFallback(ctx, j)
		}
		delay := time.Duration(quiet.ResumeInMs+int64(time.Now().UnixNano()%60_000)) * time.Millisecond
		if err := w.scheduleEmailFallback(ctx, j.userID, deferrals+1, delay); err != nil {
			return w.retry(ctx, j, fmt.Errorf("schedule quiet-hours email fallback: %w", err))
		}
		return w.completeEmailFallback(ctx, j)
	}

	if w.isUserOnline(ctx, j.userID) {
		return w.completeEmailFallback(ctx, j)
	}

	items, total, err := w.loadUnreadEmailFallbackNotifications(ctx, j.userID)
	if err != nil {
		return w.retry(ctx, j, err)
	}
	if len(items) == 0 || total == 0 {
		return w.completeEmailFallback(ctx, j)
	}

	claimToken, claimed, err := w.claimEmailFallbackGap(ctx, j.userID)
	if err != nil {
		return w.retry(ctx, j, fmt.Errorf("claim email fallback rate limit: %w", err))
	}
	if !claimed {
		return w.completeEmailFallback(ctx, j)
	}

	summary := summarizeEmailDigest(items, total)
	message := buildNotificationDigestEmail(w.frontendURL, user.Email.String, summary)
	if err := w.emailOutbox.Enqueue(ctx, message, j.id); err != nil {
		if releaseErr := w.releaseEmailFallbackGap(ctx, j.userID, claimToken); releaseErr != nil {
			w.logger.Warn("could not release email fallback rate-limit claim after enqueue failure", "userId", j.userID, "error", releaseErr)
		}
		return w.retry(ctx, j, fmt.Errorf("enqueue notification digest email: %w", err))
	}
	if err := w.commitEmailFallbackGap(ctx, j.userID, claimToken); err != nil {
		return w.retry(ctx, j, fmt.Errorf("commit email fallback rate limit after durable enqueue: %w", err))
	}
	return w.completeEmailFallback(ctx, j)
}

func (w *Worker) isUserOnline(ctx context.Context, userID string) bool {
	if w.presenceRedis == nil {
		return false
	}
	conn, err := w.presenceRedis.Acquire(ctx)
	if err != nil {
		w.logger.Warn("presence Redis unavailable during email fallback; using offline fallback", "error", err)
		return false
	}
	value, commandErr := conn.Do(ctx, "GET", "presence:"+userID)
	w.presenceRedis.Release(conn, commandErr == nil)
	if commandErr != nil {
		w.logger.Warn("presence lookup failed during email fallback; using offline fallback", "error", commandErr)
		return false
	}
	return value != nil
}

func (w *Worker) loadUnreadEmailFallbackNotifications(ctx context.Context, userID string) ([]digestItem, int, error) {
	rows, err := w.db.QueryContext(ctx, `
		SELECT "title", "body", COUNT(*) OVER()::integer AS "totalUnread"
		FROM "notifications"
		WHERE "userId" = $1
		  AND "readAt" IS NULL
		  AND "type" IN (
		    'NEW_MESSAGE'::"NotificationType",
		    'NEW_SERVICE_QUOTE'::"NotificationType",
		    'SERVICE_QUOTE_ACCEPTED'::"NotificationType",
		    'NEW_REQUEST_OFFER'::"NotificationType",
		    'REQUEST_OFFER_ACCEPTED'::"NotificationType",
		    'SERVICE_REQUEST_NEW'::"NotificationType",
		    'SERVICE_REQUEST_UPDATE'::"NotificationType",
		    'APPOINTMENT_UPDATE'::"NotificationType",
		    'STORE_MEMBER_INVITED'::"NotificationType"
		  )
		  AND "createdAt" >= NOW() - ($2 * INTERVAL '1 second')
		ORDER BY "createdAt" DESC, "id" DESC
		LIMIT $3
	`, userID, int(emailFallbackLookback.Seconds()), emailFallbackMaxItems)
	if err != nil {
		return nil, 0, fmt.Errorf("query unread email fallback notifications: %w", err)
	}
	defer rows.Close()
	items := make([]digestItem, 0, emailFallbackMaxItems)
	total := 0
	for rows.Next() {
		var item digestItem
		if err := rows.Scan(&item.Title, &item.Body, &total); err != nil {
			return nil, 0, fmt.Errorf("scan unread email fallback notification: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate unread email fallback notifications: %w", err)
	}
	return items, total, nil
}

func (w *Worker) claimEmailFallbackGap(ctx context.Context, userID string) (string, bool, error) {
	token, err := randomClaimToken()
	if err != nil {
		return "", false, err
	}
	var claimedToken string
	err = w.db.QueryRowContext(ctx, `
		INSERT INTO "notification_email_fallback_limits"
			("userId", "nextAllowedAt", "claimToken", "claimUntil", "updatedAt")
		VALUES ($1, TIMESTAMP '1970-01-01 00:00:00', $2, NOW() + INTERVAL '2 minutes', NOW())
		ON CONFLICT ("userId") DO UPDATE
		SET "claimToken" = EXCLUDED."claimToken",
		    "claimUntil" = EXCLUDED."claimUntil",
		    "updatedAt" = NOW()
		WHERE "notification_email_fallback_limits"."nextAllowedAt" <= NOW()
		  AND ("notification_email_fallback_limits"."claimUntil" IS NULL
		       OR "notification_email_fallback_limits"."claimUntil" <= NOW())
		RETURNING "claimToken"
	`, userID, token).Scan(&claimedToken)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return claimedToken, true, nil
}

func (w *Worker) commitEmailFallbackGap(ctx context.Context, userID, token string) error {
	result, err := w.db.ExecContext(ctx, `
		UPDATE "notification_email_fallback_limits"
		SET "nextAllowedAt" = NOW() + ($3 * INTERVAL '1 minute'),
		    "claimToken" = NULL,
		    "claimUntil" = NULL,
		    "updatedAt" = NOW()
		WHERE "userId" = $1 AND "claimToken" = $2
	`, userID, token, w.emailFallbackGapMinutes)
	if err != nil {
		return err
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if updated != 1 {
		return errors.New("email fallback rate-limit claim was lost before commit")
	}
	return nil
}

func (w *Worker) releaseEmailFallbackGap(ctx context.Context, userID, token string) error {
	_, err := w.db.ExecContext(ctx, `
		UPDATE "notification_email_fallback_limits"
		SET "claimToken" = NULL, "claimUntil" = NULL, "updatedAt" = NOW()
		WHERE "userId" = $1 AND "claimToken" = $2
	`, userID, token)
	return err
}

func (w *Worker) scheduleEmailFallback(ctx context.Context, userID string, deferrals int, delay time.Duration) error {
	if deferrals < 0 || deferrals > emailFallbackMaxDelay {
		return errors.New("email fallback deferral count is invalid")
	}
	sum := sha256.Sum256([]byte(userID))
	dedupeKey := fmt.Sprintf("email:%s:%d", hex.EncodeToString(sum[:]), deferrals)
	payload, err := json.Marshal(map[string]int{"deferrals": deferrals})
	if err != nil {
		return err
	}
	_, err = w.db.ExecContext(ctx, `
		INSERT INTO "go_notification_jobs"
			("id", "jobType", "userId", "payload", "dedupeKey", "availableAt", "createdAt")
		VALUES (md5(random()::text || clock_timestamp()::text || $1), 'EMAIL_FALLBACK', $2, $3::jsonb, $4, NOW() + ($5 * INTERVAL '1 millisecond'), NOW())
		ON CONFLICT ("dedupeKey")
			WHERE "dedupeKey" IS NOT NULL AND "completedAt" IS NULL AND "deadLetterAt" IS NULL
		DO UPDATE SET
			"payload" = EXCLUDED."payload",
			"availableAt" = LEAST("go_notification_jobs"."availableAt", EXCLUDED."availableAt"),
			"lastError" = NULL
	`, dedupeKey, userID, string(payload), dedupeKey, max(int64(0), delay.Milliseconds()))
	return err
}

func (w *Worker) completeEmailFallback(ctx context.Context, j job) error {
	result, err := w.db.ExecContext(ctx, `
		UPDATE "go_notification_jobs"
		SET "completedAt"=NOW(), "lockedAt"=NULL, "lockedBy"=NULL, "lastError"=NULL
		WHERE "id"=$1 AND "lockedBy"=$2
	`, j.id, w.workerID)
	return requireOneOwnedRow(result, err, "complete email fallback job")
}

// evaluateQuietHours mirrors the API's evaluateQuietHours contract. It is kept
// in this package because both push and native email fallback consume the same
// user preference JSON shape.
func evaluateQuietHours(p map[string]any, urgent bool) quietDecision {
	return evaluateQuietHoursAt(p, urgent, time.Now())
}

func evaluateQuietHoursAt(p map[string]any, urgent bool, now time.Time) quietDecision {
	if p["quietHoursEnabled"] != true {
		return quietDecision{}
	}
	allow, ok := p["quietHoursAllowUrgent"].(bool)
	if urgent && (!ok || allow) {
		return quietDecision{}
	}
	startH, startM := parseClock(p["quietHoursStart"], 22, 0)
	endH, endM := parseClock(p["quietHoursEnd"], 8, 0)
	start, end := startH*60+startM, endH*60+endM
	if start == end {
		return quietDecision{}
	}
	zone, _ := p["quietHoursTimeZone"].(string)
	if len(zone) == 0 || len(zone) > 64 {
		zone = "Asia/Gaza"
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc, _ = time.LoadLocation("Asia/Gaza")
	}
	local := now.In(loc)
	minute := local.Hour()*60 + local.Minute()
	inside := start < end && minute >= start && minute < end || start > end && (minute >= start || minute < end)
	if !inside {
		return quietDecision{}
	}
	until := (end - minute + 1440) % 1440
	ms := int64(until*60_000 - local.Second()*1000)
	if ms < 1000 {
		ms = 1000
	}
	return quietDecision{Blocked: true, ResumeInMs: ms}
}
