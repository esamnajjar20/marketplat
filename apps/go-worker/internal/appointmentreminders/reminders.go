// Package appointmentreminders ports apps/api/src/scripts/appointmentReminders.ts.
//
//   - Reminder: SCHEDULED appointments starting within ReminderWindow.
//   - Review request: COMPLETED appointments that ended at least ReviewDelay ago
//     (and within ReviewMaxAge) whose service request has no review yet.
//
// Each batch runs in one transaction: due rows are locked with
// FOR UPDATE SKIP LOCKED, their idempotency marker (reminderSentAt /
// reviewRequestedAt) is set, and the in-app notification plus its durable
// push-dispatch intent are inserted atomically. As in the Express script the
// marker is set even when the customer has disabled `serviceQuotes`, so a
// disabled customer is never re-evaluated. Live fan-out (SSE/unread cache) stays
// with Express through the durable-notification callback.
package appointmentreminders

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

// AdvisoryLockID is shared by every runner of this job; it must never be reused.
const AdvisoryLockID int64 = 731904309

const ReminderWindow = 24 * time.Hour
const ReviewDelay = 2 * time.Hour
const ReviewMaxAge = 7 * 24 * time.Hour
const BatchSize = 200
const MaxBatches = 25
const TimeZone = "Asia/Gaza"

type kind struct {
	name       string
	titleText  string
	status     string
	tagSuffix  string
	selectSQL  string
	markerSQL  string
	bodyFor    func(listingTitle string, start time.Time, loc *time.Location) string
	windowArgs func(now time.Time) (time.Time, time.Time)
}

type Result struct {
	Reminders       int64    `json:"reminders"`
	ReviewRequests  int64    `json:"reviewRequests"`
	NotificationIDs []string `json:"notificationIds"`
}

type due struct {
	AppointmentID string
	RequestID     string
	CustomerID    string
	Title         string
	Time          time.Time
	Allowed       bool
}

const allowedSQL = `(u."id" IS NOT NULL AND COALESCE(u."notificationPreferences" ->> 'serviceQuotes', 'true') <> 'false')`

var reminderKind = kind{
	name: "reminder", titleText: "تذكير بموعدك", status: "REMINDER", tagSuffix: "reminder",
	selectSQL: `
		SELECT a."id", r."id", r."customerId", l."title", a."scheduledStart", ` + allowedSQL + `
		FROM "appointments" a
		INNER JOIN "service_requests" r ON r."id" = a."requestId"
		INNER JOIN "service_listings" l ON l."id" = r."listingId"
		LEFT JOIN "users" u ON u."id" = r."customerId"
		WHERE a."status" = 'SCHEDULED' AND a."reminderSentAt" IS NULL AND a."requestId" IS NOT NULL
		  AND a."scheduledStart" > $1 AND a."scheduledStart" <= $2
		ORDER BY a."scheduledStart" ASC, a."id" ASC
		LIMIT $3
		FOR UPDATE OF a SKIP LOCKED`,
	markerSQL: `UPDATE "appointments" SET "reminderSentAt" = $1 WHERE "id" = ANY($2::text[]) AND "status" = 'SCHEDULED' AND "reminderSentAt" IS NULL`,
	bodyFor: func(listingTitle string, start time.Time, loc *time.Location) string {
		return fmt.Sprintf("موعدك لخدمة \"%s\" — %s", listingTitle, FormatGazaDateTime(start, loc))
	},
	windowArgs: func(now time.Time) (time.Time, time.Time) { return now, now.Add(ReminderWindow) },
}

var reviewKind = kind{
	name: "review", titleText: "قيّم الخدمة", status: "REVIEW_REQUEST", tagSuffix: "review",
	selectSQL: `
		SELECT a."id", r."id", r."customerId", l."title", a."scheduledEnd", ` + allowedSQL + `
		FROM "appointments" a
		INNER JOIN "service_requests" r ON r."id" = a."requestId"
		INNER JOIN "service_listings" l ON l."id" = r."listingId"
		LEFT JOIN "users" u ON u."id" = r."customerId"
		WHERE a."status" = 'COMPLETED' AND a."reviewRequestedAt" IS NULL AND a."requestId" IS NOT NULL
		  AND a."scheduledEnd" >= $1 AND a."scheduledEnd" <= $2
		  AND NOT EXISTS (SELECT 1 FROM "service_reviews" sr WHERE sr."requestId" = a."requestId")
		ORDER BY a."scheduledEnd" ASC, a."id" ASC
		LIMIT $3
		FOR UPDATE OF a SKIP LOCKED`,
	markerSQL: `UPDATE "appointments" SET "reviewRequestedAt" = $1 WHERE "id" = ANY($2::text[]) AND "status" = 'COMPLETED' AND "reviewRequestedAt" IS NULL`,
	bodyFor: func(listingTitle string, _ time.Time, _ *time.Location) string {
		return fmt.Sprintf("كيف كانت تجربتك مع \"%s\"؟ شاركنا تقييمك", listingTitle)
	},
	// earliest = now-ReviewMaxAge, latest = now-ReviewDelay
	windowArgs: func(now time.Time) (time.Time, time.Time) { return now.Add(-ReviewMaxAge), now.Add(-ReviewDelay) },
}

const insertSQL = `
	WITH input AS (
		SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
		       AS t("appointmentId", "requestId", "userId", "body")
	), created AS (
		INSERT INTO "notifications" ("id", "userId", "type", "title", "body", "data", "createdAt")
		SELECT gen_random_uuid()::text, i."userId", 'APPOINTMENT_UPDATE'::"NotificationType", $5, i."body",
		       jsonb_build_object('requestId', i."requestId", 'appointmentId', i."appointmentId", 'status', $6::text), NOW()
		FROM input i
		RETURNING "id", "userId", "title", "body", "data"
	), dispatches AS (
		INSERT INTO "notification_push_dispatches"
			("id", "notificationId", "userId", "payload", "idempotencyKey", "createdAt", "availableAt")
		SELECT gen_random_uuid()::text, c."id", c."userId",
		       jsonb_build_object(
		         'title', c."title", 'body', c."body",
		         'url', '/service-requests/' || (c."data" ->> 'requestId'),
		         'tag', 'appointment-' || (c."data" ->> 'appointmentId') || '-' || $7::text,
		         'type', 'APPOINTMENT_UPDATE'),
		       'push:' || c."id", NOW(), NOW()
		FROM created c
		RETURNING "id"
	)
	SELECT COALESCE((SELECT json_agg("id")::text FROM created), '[]'),
	       (SELECT COUNT(*)::bigint FROM dispatches)`

// Run sends reminders then review requests. It returns the IDs of the created
// notifications so the caller can trigger Express's live fan-out.
func Run(ctx context.Context, conn *sql.Conn, now time.Time) (Result, error) {
	loc, err := time.LoadLocation(TimeZone)
	if err != nil {
		loc = nil // FormatGazaDateTime falls back to ISO, like the Express catch branch
	}
	result := Result{NotificationIDs: []string{}}
	for _, k := range []*kind{&reminderKind, &reviewKind} {
		count, ids, err := runKind(ctx, conn, k, now, loc)
		result.NotificationIDs = append(result.NotificationIDs, ids...)
		if k == &reminderKind {
			result.Reminders = count
		} else {
			result.ReviewRequests = count
		}
		if err != nil {
			return result, fmt.Errorf("%s batch: %w", k.name, err)
		}
	}
	return result, nil
}

func runKind(ctx context.Context, conn *sql.Conn, k *kind, now time.Time, loc *time.Location) (int64, []string, error) {
	var total int64
	ids := []string{}
	for batch := 0; batch < MaxBatches; batch++ {
		n, batchIDs, fetched, err := runBatch(ctx, conn, k, now, loc)
		if err != nil {
			return total, ids, err
		}
		total += n
		ids = append(ids, batchIDs...)
		if fetched < BatchSize {
			break
		}
	}
	return total, ids, nil
}

func runBatch(ctx context.Context, conn *sql.Conn, k *kind, now time.Time, loc *time.Location) (created int64, ids []string, fetched int, err error) {
	tx, err := conn.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return 0, nil, 0, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `SET LOCAL statement_timeout = '30s'`); err != nil {
		return 0, nil, 0, err
	}

	lo, hi := k.windowArgs(now)
	rows, err := tx.QueryContext(ctx, k.selectSQL, lo, hi, BatchSize)
	if err != nil {
		return 0, nil, 0, err
	}
	var rowsDue []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.AppointmentID, &d.RequestID, &d.CustomerID, &d.Title, &d.Time, &d.Allowed); err != nil {
			_ = rows.Close()
			return 0, nil, 0, err
		}
		rowsDue = append(rowsDue, d)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, nil, 0, err
	}
	_ = rows.Close()
	if len(rowsDue) == 0 {
		return 0, []string{}, 0, nil
	}

	claimIDs := make([]string, 0, len(rowsDue))
	var apptIDs, reqIDs, userIDs, bodies []string
	for _, d := range rowsDue {
		claimIDs = append(claimIDs, d.AppointmentID)
		if !d.Allowed {
			continue
		}
		apptIDs = append(apptIDs, d.AppointmentID)
		reqIDs = append(reqIDs, d.RequestID)
		userIDs = append(userIDs, d.CustomerID)
		bodies = append(bodies, k.bodyFor(d.Title, d.Time, loc))
	}
	if _, err := tx.ExecContext(ctx, k.markerSQL, now, textArray(claimIDs)); err != nil {
		return 0, nil, 0, err
	}
	ids = []string{}
	if len(apptIDs) > 0 {
		var idsJSON string
		var dispatches int64
		if err := tx.QueryRowContext(ctx, insertSQL,
			textArray(apptIDs), textArray(reqIDs), textArray(userIDs), textArray(bodies),
			k.titleText, k.status, k.tagSuffix,
		).Scan(&idsJSON, &dispatches); err != nil {
			return 0, nil, 0, err
		}
		if err := json.Unmarshal([]byte(idsJSON), &ids); err != nil {
			return 0, nil, 0, fmt.Errorf("decode notification IDs: %w", err)
		}
		if len(ids) != len(apptIDs) || int64(len(ids)) != dispatches {
			return 0, nil, 0, fmt.Errorf("inconsistent insert: expected=%d notifications=%d dispatches=%d", len(apptIDs), len(ids), dispatches)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, 0, err
	}
	return int64(len(ids)), ids, len(rowsDue), nil
}
