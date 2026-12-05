package fraudmonitor

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"time"
)

// History retention and stale-claim bounds. These mirror the Express
// fraud-monitor service contract and must change together with it.
const (
	HistoryRetentionDays = 180
	RunningStaleMinutes  = 45

	FailureScanFailed         = "SCAN_FAILED"
	FailureHistoryWriteFailed = "HISTORY_WRITE_FAILED"
	failureStaleRun           = "STALE_RUN"
)

var scheduledForPattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// validateScheduledFor enforces the same calendar-date contract as the Express
// service: an exact YYYY-MM-DD Asia/Gaza date that round-trips unchanged.
func validateScheduledFor(scheduledFor string) error {
	if !scheduledForPattern.MatchString(scheduledFor) {
		return errors.New("a valid Asia/Gaza scheduled date is required for fraud monitoring")
	}
	parsed, err := time.Parse("2006-01-02", scheduledFor)
	if err != nil || parsed.Format("2006-01-02") != scheduledFor {
		return errors.New("a valid Asia/Gaza scheduled date is required for fraud monitoring")
	}
	return nil
}

// claimScheduledRun inserts the scheduled history row, or re-claims it when the
// previous attempt failed or went stale. alreadyCompleted is true when the date
// already holds a COMPLETED record; ErrAlreadyRunning reports a fresh RUNNING
// claim owned by another runner.
func claimScheduledRun(ctx context.Context, db *sql.DB, scheduledFor string) (id string, alreadyCompleted bool, err error) {
	err = db.QueryRowContext(ctx, `
		INSERT INTO "fraud_monitor_scan_runs"
			("trigger", "scheduledFor", "status", "startedAt", "attempts")
		VALUES ('SCHEDULED', $1::date, 'RUNNING', NOW(), 1)
		ON CONFLICT ("scheduledFor") DO UPDATE
			SET "status" = 'RUNNING',
			    "startedAt" = NOW(),
			    "completedAt" = NULL,
			    "durationMillis" = NULL,
			    "executionPath" = NULL,
			    "failureCode" = NULL,
			    "attempts" = "fraud_monitor_scan_runs"."attempts" + 1
		WHERE "fraud_monitor_scan_runs"."status" = 'FAILED'
		   OR ("fraud_monitor_scan_runs"."status" = 'RUNNING'
		       AND "fraud_monitor_scan_runs"."startedAt" < NOW() - ($2 * INTERVAL '1 minute'))
		RETURNING "id"::text
	`, scheduledFor, RunningStaleMinutes).Scan(&id)
	if err == nil {
		return id, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", false, fmt.Errorf("claim scheduled fraud monitor history run: %w", err)
	}

	var status string
	if lookupErr := db.QueryRowContext(ctx, `
		SELECT "status" FROM "fraud_monitor_scan_runs" WHERE "scheduledFor" = $1::date LIMIT 1
	`, scheduledFor).Scan(&status); lookupErr != nil {
		return "", false, fmt.Errorf("inspect fraud monitor history claim: %w", lookupErr)
	}
	switch status {
	case "COMPLETED":
		return "", true, nil
	case "RUNNING":
		return "", false, ErrAlreadyRunning
	}
	return "", false, errors.New("could not claim scheduled fraud monitor history run")
}

// markRunFailed records the failure state; it only updates a row this runner
// still owns (status RUNNING).
func markRunFailed(ctx context.Context, db *sql.DB, id string, startedAt time.Time, failureCode string) error {
	_, err := db.ExecContext(ctx, `
		UPDATE "fraud_monitor_scan_runs"
		SET "status" = 'FAILED', "completedAt" = NOW(),
		    "durationMillis" = $2,
		    "failureCode" = $3
		WHERE "id" = $1::uuid AND "status" = 'RUNNING'
	`, id, time.Since(startedAt).Milliseconds(), failureCode)
	if err != nil {
		return fmt.Errorf("record fraud monitor failure state: %w", err)
	}
	return nil
}

// persistSuccessfulScan writes the per-check snapshots and completes the run
// row with executionPath GO in one transaction, exactly like the Express
// persistSuccessfulScan.
func persistSuccessfulScan(ctx context.Context, db *sql.DB, id string, report Report) error {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return fmt.Errorf("begin fraud monitor history write: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, check := range report.Checks {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO "fraud_monitor_check_snapshots"
				("scanRunId", "checkCode", "severity", "findingCount", "sampleCount")
			VALUES ($1::uuid, $2, $3, $4, $5)
		`, id, check.Code, check.Severity, check.Count, len(check.Samples)); err != nil {
			return fmt.Errorf("record fraud monitor check snapshot %s: %w", check.Code, err)
		}
	}

	result, err := tx.ExecContext(ctx, `
		UPDATE "fraud_monitor_scan_runs"
		SET "status" = 'COMPLETED', "executionPath" = 'GO',
		    "completedAt" = NOW(), "durationMillis" = $2,
		    "checkCount" = $3, "findingCount" = $4,
		    "criticalCount" = $5, "warningCount" = $6,
		    "infoCount" = $7, "failureCode" = NULL
		WHERE "id" = $1::uuid AND "status" = 'RUNNING'
	`, id, report.DurationMillis, report.CheckCount, report.FindingCount,
		report.BySeverity.Critical, report.BySeverity.Warning, report.BySeverity.Info)
	if err != nil {
		return fmt.Errorf("complete fraud monitor history run: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("inspect fraud monitor history completion: %w", err)
	}
	if changed != 1 {
		return errors.New("fraud monitor history run lost its RUNNING claim")
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit fraud monitor history write: %w", err)
	}
	return nil
}

// RunScheduled executes the daily scan and records it in the fraud monitor
// history tables with executionPath GO. ran is false (with a nil error) when
// the scheduled date already has a completed history record.
func RunScheduled(ctx context.Context, db *sql.DB, scheduledFor string) (ran bool, err error) {
	if db == nil {
		return false, errors.New("fraud monitor database is required")
	}
	if err := validateScheduledFor(scheduledFor); err != nil {
		return false, err
	}
	id, alreadyCompleted, err := claimScheduledRun(ctx, db, scheduledFor)
	if err != nil {
		return false, err
	}
	if alreadyCompleted {
		return false, nil
	}

	startedAt := time.Now()
	report, scanErr := Scan(ctx, db)
	if scanErr != nil {
		if markErr := markRunFailed(ctx, db, id, startedAt, FailureScanFailed); markErr != nil {
			return false, fmt.Errorf("%w (additionally %v)", scanErr, markErr)
		}
		return false, scanErr
	}
	if err := persistSuccessfulScan(ctx, db, id, report); err != nil {
		if markErr := markRunFailed(ctx, db, id, startedAt, FailureHistoryWriteFailed); markErr != nil {
			return false, fmt.Errorf("%w (additionally %v)", err, markErr)
		}
		return false, err
	}
	return true, nil
}

// PruneHistory retires stale RUNNING claims and deletes history older than the
// retention window. It returns the number of deleted rows.
func PruneHistory(ctx context.Context, db *sql.DB) (int64, error) {
	if db == nil {
		return 0, errors.New("fraud monitor database is required")
	}
	if _, err := db.ExecContext(ctx, `
		UPDATE "fraud_monitor_scan_runs"
		SET "status" = 'FAILED', "completedAt" = NOW(),
		    "failureCode" = $1
		WHERE "status" = 'RUNNING'
		  AND "startedAt" < NOW() - ($2 * INTERVAL '1 minute')
	`, failureStaleRun, RunningStaleMinutes); err != nil {
		return 0, fmt.Errorf("retire stale fraud monitor runs: %w", err)
	}
	result, err := db.ExecContext(ctx, `
		DELETE FROM "fraud_monitor_scan_runs"
		WHERE "status" <> 'RUNNING'
		  AND "startedAt" < NOW() - ($1 * INTERVAL '1 day')
	`, HistoryRetentionDays)
	if err != nil {
		return 0, fmt.Errorf("prune fraud monitor history: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("inspect fraud monitor history prune: %w", err)
	}
	return deleted, nil
}
