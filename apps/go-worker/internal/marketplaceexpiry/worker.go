// Package marketplaceexpiry seeds and dispatches expiration jobs for unpaid
// online Marketplace orders. Domain cancellation is delegated to the existing
// Express service so stock restoration and the transactional notification
// outbox remain exactly the same as a user-initiated cancellation.
package marketplaceexpiry

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	DefaultBatchSize = 20
	MaxAttempts      = 12
)

type Config struct {
	APIBaseURL string
	APIToken   string
	TTLHours   int
	BatchSize  int
	Client     *http.Client
}

type result struct {
	OrderID string `json:"orderId"`
}

// Run seeds stale non-COD unpaid orders and delivers a bounded number of due
// jobs to the authenticated API domain adapter. A zero TTL disables the feature
// because auto-cancel policy must be explicitly selected by the operator.
func Run(ctx context.Context, conn *sql.Conn, cfg Config, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("marketplace order expiry requires a database connection")
	}
	if cfg.TTLHours == 0 {
		return map[string]any{"enabled": false, "reason": "MARKETPLACE_ORDER_PENDING_TTL_HOURS is zero"}, nil
	}
	if cfg.TTLHours < 1 || cfg.TTLHours > 720 {
		return nil, errors.New("marketplace order expiry TTL must be between 1 and 720 hours")
	}
	if strings.TrimSpace(cfg.APIBaseURL) == "" || strings.TrimSpace(cfg.APIToken) == "" {
		return nil, errors.New("marketplace order expiry requires API URL and worker token")
	}
	batch := cfg.BatchSize
	if batch <= 0 || batch > 500 {
		batch = DefaultBatchSize
	}
	if _, err := conn.ExecContext(ctx, `WITH old_jobs AS (
		SELECT "orderId" FROM "marketplace_order_expiry_jobs"
		WHERE ("completedAt" IS NOT NULL AND "completedAt" < $1::timestamp - INTERVAL '30 days')
		   OR ("deadLetterAt" IS NOT NULL AND "deadLetterAt" < $1::timestamp - INTERVAL '90 days')
		ORDER BY COALESCE("completedAt", "deadLetterAt") ASC LIMIT 500 FOR UPDATE SKIP LOCKED
	) DELETE FROM "marketplace_order_expiry_jobs" j USING old_jobs o WHERE j."orderId" = o."orderId"`, now.UTC()); err != nil {
		return nil, fmt.Errorf("prune completed marketplace expiry jobs: %w", err)
	}

	seeded, err := conn.ExecContext(ctx, `
		INSERT INTO "marketplace_order_expiry_jobs" ("orderId", "availableAt", "createdAt")
		SELECT o."id", $1, $1
		FROM "marketplace_orders" o
		WHERE o."status" = 'PENDING'
		  AND o."paymentStatus" = 'UNPAID'
		  AND o."paymentMethod" <> 'CASH_ON_DELIVERY'
		  AND o."createdAt" <= $1::timestamp - ($2 * INTERVAL '1 hour')
		  AND NOT EXISTS (
		    SELECT 1 FROM "marketplace_order_expiry_jobs" j
		    WHERE j."orderId" = o."id" AND (j."completedAt" IS NOT NULL OR j."deadLetterAt" IS NOT NULL)
		  )
		ON CONFLICT ("orderId") DO NOTHING
	`, now.UTC(), cfg.TTLHours)
	if err != nil {
		return nil, fmt.Errorf("seed marketplace order expiry jobs: %w", err)
	}
	seededCount, _ := seeded.RowsAffected()

	rows, err := conn.QueryContext(ctx, `
		WITH candidates AS (
			SELECT "orderId" FROM "marketplace_order_expiry_jobs"
			WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL
			  AND "availableAt" <= $1::timestamp
			  AND ("lockedAt" IS NULL OR "lockedAt" < $1::timestamp - INTERVAL '5 minutes')
			ORDER BY "availableAt", "createdAt", "orderId"
			LIMIT $2 FOR UPDATE SKIP LOCKED
		), claimed AS (
			UPDATE "marketplace_order_expiry_jobs" j
			SET "lockedAt" = $1, "lockedBy" = 'go-scheduler', "attempts" = j."attempts" + 1
			FROM candidates c WHERE j."orderId" = c."orderId"
			RETURNING j."orderId", j."attempts"
		)
		SELECT "orderId", "attempts" FROM claimed ORDER BY "orderId"
	`, now.UTC(), batch)
	if err != nil {
		return nil, fmt.Errorf("claim marketplace order expiry jobs: %w", err)
	}
	type claimedJob struct {
		id       string
		attempts int
	}
	jobs := make([]claimedJob, 0, batch)
	for rows.Next() {
		var item claimedJob
		if err := rows.Scan(&item.id, &item.attempts); err != nil {
			_ = rows.Close()
			return nil, err
		}
		jobs = append(jobs, item)
	}
	rowsErr, closeErr := rows.Err(), rows.Close()
	if rowsErr != nil {
		return nil, rowsErr
	}
	if closeErr != nil {
		return nil, closeErr
	}

	client := cfg.Client
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second}
	}
	base := strings.TrimRight(cfg.APIBaseURL, "/")
	completed, retried, dead := int64(0), int64(0), int64(0)
	for _, job := range jobs {
		body, _ := json.Marshal(result{OrderID: job.id})
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, base+"/internal/go-worker/expire-marketplace-order", bytes.NewReader(body))
		if reqErr == nil {
			req.Header.Set("Authorization", "Bearer "+cfg.APIToken)
			req.Header.Set("Content-Type", "application/json")
			resp, callErr := client.Do(req)
			if callErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
				_ = resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					callErr = nil
				} else {
					callErr = fmt.Errorf("API returned HTTP %d", resp.StatusCode)
				}
			}
			reqErr = callErr
		}
		if reqErr == nil {
			_, err = conn.ExecContext(ctx, `UPDATE "marketplace_order_expiry_jobs" SET "completedAt"=$2, "lockedAt"=NULL, "lockedBy"=NULL, "lastError"=NULL WHERE "orderId"=$1`, job.id, now.UTC())
			if err != nil {
				return nil, fmt.Errorf("complete order expiry %s: %w", job.id, err)
			}
			completed++
			continue
		}
		if job.attempts >= MaxAttempts {
			_, err = conn.ExecContext(ctx, `UPDATE "marketplace_order_expiry_jobs" SET "deadLetterAt"=$2, "lockedAt"=NULL, "lockedBy"=NULL, "lastError"=$3 WHERE "orderId"=$1`, job.id, now.UTC(), truncate(reqErr.Error(), 900))
			dead++
		} else {
			delayMinutes := 1 << min(job.attempts, 8)
			_, err = conn.ExecContext(ctx, `UPDATE "marketplace_order_expiry_jobs" SET "availableAt"=$2 + ($3 * INTERVAL '1 minute'), "lockedAt"=NULL, "lockedBy"=NULL, "lastError"=$4 WHERE "orderId"=$1`, job.id, now.UTC(), delayMinutes, truncate(reqErr.Error(), 900))
			retried++
		}
		if err != nil {
			return nil, fmt.Errorf("reschedule order expiry %s: %w", job.id, err)
		}
	}
	return map[string]any{"enabled": true, "ttlHours": cfg.TTLHours, "jobsSeeded": seededCount, "jobsClaimed": len(jobs), "completed": completed, "retried": retried, "deadLetter": dead}, nil
}

func truncate(value string, max int) string {
	if len(value) > max {
		return value[:max]
	}
	return value
}
