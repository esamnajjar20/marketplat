// Package failedtaskreplay replays only explicitly allowlisted, idempotent
// notification fan-outs. Tasks without sufficient payload or a proven
// idempotency contract are moved to NEEDS_REVIEW, never guessed at.
package failedtaskreplay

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
	DefaultBatchSize = 8
	MaxAttempts      = 8
	MaxReplayAge     = 7 * 24 * time.Hour
)

type Config struct {
	APIBaseURL string
	APIToken   string
	BatchSize  int
	Client     *http.Client
}

type task struct {
	ID      string
	Type    string
	Payload []byte
	Attempt int
}

// Run replays at most one bounded page. PostgreSQL leases and SKIP LOCKED make
// it safe for multiple Go replicas; each callback is idempotent by task ID.
func Run(ctx context.Context, conn *sql.Conn, cfg Config, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("failed-task replay requires a database connection")
	}
	if strings.TrimSpace(cfg.APIBaseURL) == "" || strings.TrimSpace(cfg.APIToken) == "" {
		return nil, errors.New("failed-task replay requires API URL and worker token")
	}
	batch := cfg.BatchSize
	if batch < 1 || batch > 100 {
		batch = DefaultBatchSize
	}
	now = now.UTC()
	// These types do not have a safe replay contract with their current payloads.
	// Keep them visible to operators instead of silently retrying them.
	unsupported, err := conn.ExecContext(ctx, `
		UPDATE "failed_background_tasks"
		SET "replayStatus"='NEEDS_REVIEW',
		    "nextAttemptAt"=NULL,
		    "lockedAt"=NULL,
		    "lockedBy"=NULL,
		    "replayError"=LEFT(COALESCE(NULLIF("replayError", '' ) || '; ', '') || 'No automatic replay contract is defined for this task type', 1000)
		WHERE "resolved"=FALSE AND "replayStatus" IN ('UNATTEMPTED','RETRY')
		  AND "taskType" NOT IN ('FAVORITED_AD_PRICE_CHANGED','FAVORITED_AD_SOLD')
		  AND ("lockedAt" IS NULL OR "lockedAt" < $1::timestamp - INTERVAL '5 minutes')
	`, now)
	if err != nil {
		return nil, fmt.Errorf("mark unsupported failed tasks for review: %w", err)
	}
	unsupportedCount, _ := unsupported.RowsAffected()

	// Old notifications are not useful enough to justify surprising users with
	// a burst after a deployment or long outage. Keep them visible for manual
	// review instead of replaying anything older than one week automatically.
	stale, err := conn.ExecContext(ctx, `
		UPDATE "failed_background_tasks"
		SET "replayStatus"='NEEDS_REVIEW', "nextAttemptAt"=NULL,
		    "lockedAt"=NULL, "lockedBy"=NULL,
		    "replayError"=LEFT(COALESCE(NULLIF("replayError", '' ) || '; ', '') || 'Automatic replay age limit exceeded (7 days)', 1000)
		WHERE "resolved"=FALSE
		  AND "taskType" IN ('FAVORITED_AD_PRICE_CHANGED','FAVORITED_AD_SOLD')
		  AND "replayStatus" IN ('UNATTEMPTED','RETRY')
		  AND "createdAt" < $1::timestamp - ($2 * INTERVAL '1 second')
		  AND ("lockedAt" IS NULL OR "lockedAt" < $1::timestamp - INTERVAL '5 minutes')
	`, now, int64(MaxReplayAge.Seconds()))
	if err != nil {
		return nil, fmt.Errorf("move stale failed tasks to review: %w", err)
	}
	staleCount, _ := stale.RowsAffected()

	rows, err := conn.QueryContext(ctx, `
		WITH candidates AS (
			SELECT "id" FROM "failed_background_tasks"
			WHERE "resolved"=FALSE
			  AND "taskType" IN ('FAVORITED_AD_PRICE_CHANGED','FAVORITED_AD_SOLD')
			  AND "replayStatus" IN ('UNATTEMPTED','RETRY')
			  AND COALESCE("nextAttemptAt", TIMESTAMP 'epoch') <= $1::timestamp
			  AND "attempts" < $3
			  AND "createdAt" >= $1::timestamp - ($4 * INTERVAL '1 second')
			  AND ("lockedAt" IS NULL OR "lockedAt" < $1::timestamp - INTERVAL '5 minutes')
			ORDER BY COALESCE("nextAttemptAt", "createdAt"), "createdAt", "id"
			LIMIT $2 FOR UPDATE SKIP LOCKED
		), claimed AS (
			UPDATE "failed_background_tasks" f
			SET "lockedAt"=$1,"lockedBy"='go-failed-task-replay',
			    "attempts"=f."attempts"+1,"lastAttemptAt"=$1,"replayStatus"='REPLAYING'
			FROM candidates c WHERE f."id"=c."id"
			RETURNING f."id",f."taskType",f."payload",f."attempts"
		)
		SELECT "id","taskType","payload","attempts" FROM claimed ORDER BY "id"
	`, now, batch, MaxAttempts, int64(MaxReplayAge.Seconds()))
	if err != nil {
		return nil, fmt.Errorf("claim failed background tasks: %w", err)
	}
	jobs := make([]task, 0, batch)
	for rows.Next() {
		var item task
		if err := rows.Scan(&item.ID, &item.Type, &item.Payload, &item.Attempt); err != nil {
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
		client = &http.Client{Timeout: 20 * time.Second}
	}
	base := strings.TrimRight(cfg.APIBaseURL, "/")
	completed, retried, review := int64(0), int64(0), int64(unsupportedCount+staleCount)
	for _, item := range jobs {
		body, _ := json.Marshal(map[string]any{"taskId": item.ID, "taskType": item.Type, "payload": json.RawMessage(item.Payload)})
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, base+"/internal/go-worker/replay-failed-task", bytes.NewReader(body))
		if reqErr == nil {
			req.Header.Set("Authorization", "Bearer "+cfg.APIToken)
			req.Header.Set("Content-Type", "application/json")
			resp, callErr := client.Do(req)
			if callErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
				_ = resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					callErr = nil
				} else if isPermanentHTTPStatus(resp.StatusCode) {
					callErr = permanentError{fmt.Sprintf("API returned permanent HTTP %d", resp.StatusCode)}
				} else {
					callErr = fmt.Errorf("API returned HTTP %d", resp.StatusCode)
				}
			}
			reqErr = callErr
		}
		if reqErr == nil {
			_, err = conn.ExecContext(ctx, `UPDATE "failed_background_tasks" SET "resolved"=TRUE,"resolvedAt"=$2,"replayStatus"='COMPLETED',"nextAttemptAt"=NULL,"lockedAt"=NULL,"lockedBy"=NULL,"replayError"=NULL WHERE "id"=$1 AND "lockedBy"='go-failed-task-replay'`, item.ID, now)
			if err != nil {
				return nil, fmt.Errorf("mark failed task %s complete: %w", item.ID, err)
			}
			completed++
			continue
		}
		var perm permanentError
		if errors.As(reqErr, &perm) || item.Attempt >= MaxAttempts {
			_, err = conn.ExecContext(ctx, `UPDATE "failed_background_tasks" SET "replayStatus"='NEEDS_REVIEW',"nextAttemptAt"=NULL,"lockedAt"=NULL,"lockedBy"=NULL,"replayError"=$2 WHERE "id"=$1 AND "lockedBy"='go-failed-task-replay'`, item.ID, truncate(reqErr.Error(), 1000))
			review++
		} else {
			delay := time.Duration(min(5*(1<<min(item.Attempt, 9)), 3600)) * time.Second
			_, err = conn.ExecContext(ctx, `UPDATE "failed_background_tasks" SET "replayStatus"='RETRY',"nextAttemptAt"=$2,"lockedAt"=NULL,"lockedBy"=NULL,"replayError"=$3 WHERE "id"=$1 AND "lockedBy"='go-failed-task-replay'`, item.ID, now.Add(delay), truncate(reqErr.Error(), 1000))
			retried++
		}
		if err != nil {
			return nil, fmt.Errorf("reschedule failed task %s: %w", item.ID, err)
		}
	}
	return map[string]any{"claimed": len(jobs), "completed": completed, "retried": retried, "needsReview": review}, nil
}

// 404/401/403 and 5xx can be caused by rolling deployment, temporary
// routing, or credentials propagation. Retry those with the bounded attempt
// budget; only malformed/unacceptable payloads are immediately terminal.
func isPermanentHTTPStatus(status int) bool {
	return status == http.StatusBadRequest || status == http.StatusRequestEntityTooLarge || status == http.StatusUnprocessableEntity
}

type permanentError struct{ message string }

func (e permanentError) Error() string { return e.message }

func truncate(value string, max int) string {
	if len(value) > max {
		return value[:max]
	}
	return value
}
