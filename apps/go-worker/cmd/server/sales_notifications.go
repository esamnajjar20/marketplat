package main

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"marketplat/apps/go-worker/internal/salesjobs"
)

// salesNotificationJob binds one sales notification job to its business-hour
// rule and shared advisory lock. The selection mirrors
// apps/api/src/shared/notifications/salesNotificationSchedule.ts exactly:
// hour-level matching in the Asia/Gaza business timezone, with Sunday-only
// jobs for the debt reminder and weekly report.
type salesNotificationJob struct {
	job        string
	lockID     int64
	label      string
	hour       int
	sundayOnly bool
}

var salesNotificationJobs = []salesNotificationJob{
	{job: salesjobs.OverdueInstallments, lockID: salesInstallmentLockID, label: "sales overdue installments", hour: 8},
	{job: salesjobs.DailyReminder, lockID: salesDailyReminderLockID, label: "sales daily reminder", hour: 20},
	{job: salesjobs.DebtReminder, lockID: salesDebtReminderLockID, label: "sales debt reminder", hour: 9, sundayOnly: true},
	{job: salesjobs.WeeklyReport, lockID: weeklySalesReportLockID, label: "weekly sales report", hour: 9, sundayOnly: true},
}

// dueSalesNotificationJobs returns the jobs due at the given instant in the
// business timezone. Selection is hour-level only; the jobs' day-keyed
// idempotency marks and advisory locks make repeat ticks within the same hour
// no-ops, so no ledger is required (same guarantee as the legacy hourly
// workflow runner).
func dueSalesNotificationJobs(now time.Time, location *time.Location) []salesNotificationJob {
	localNow := now.In(location)
	due := make([]salesNotificationJob, 0, len(salesNotificationJobs))
	for _, job := range salesNotificationJobs {
		if job.hour != localNow.Hour() {
			continue
		}
		if job.sundayOnly && localNow.Weekday() != time.Sunday {
			continue
		}
		due = append(due, job)
	}
	return due
}

type salesNotificationJobResult struct {
	Job                   string `json:"job"`
	Status                string `json:"status"`
	NotificationsCreated  int64  `json:"notificationsCreated,omitempty"`
	PushDispatchesCreated int64  `json:"pushDispatchesCreated,omitempty"`
	Error                 string `json:"error,omitempty"`
}

// runDueSalesNotifications is the Go-native twin of the hourly
// sales-notifications workflow: select the due jobs in Asia/Gaza local time
// and run each natively under its shared advisory lock. The internal
// scheduler ticker invokes this every few minutes; the Express child scripts
// remain as manual/adapter fallbacks with the same locks and idempotency
// keys, so an overlapping legacy run cannot duplicate a notification.
func (s *server) runDueSalesNotifications(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !requireEmptyJSONObject(w, r, 1024) {
		return
	}
	location, err := time.LoadLocation("Asia/Gaza")
	if err != nil {
		s.logger.Error("load sales-notification business timezone", "error", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "business timezone is unavailable"})
		return
	}

	due := dueSalesNotificationJobs(time.Now(), location)
	results := make([]salesNotificationJobResult, 0, len(due))
	for _, job := range due {
		job := job
		result, ran, runErr := s.runLockedJobDirect(r.Context(), lockedJob{
			lockID:  job.lockID,
			name:    job.label,
			timeout: defaultLockedJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn) (any, error) {
				return salesjobs.Run(ctx, conn, job.job, time.Now().UTC())
			},
		})
		entry := salesNotificationJobResult{Job: job.job}
		switch {
		case runErr != nil:
			entry.Status = "failed"
			entry.Error = "job execution failed"
			s.logger.Error("sales notification job failed", "job", job.job, "error", runErr)
		case !ran:
			entry.Status = "already-running"
		default:
			entry.Status = "completed"
			if salesResult, ok := result.(salesjobs.Result); ok {
				entry.NotificationsCreated = salesResult.NotificationsCreated
				entry.PushDispatchesCreated = salesResult.PushDispatchesCreated
			}
			s.publishNativeJobNotifications(r.Context(), result)
			s.logger.Info("sales notification job completed", "job", job.job, "result", result)
		}
		results = append(results, entry)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"timeZone": location.String(),
		"due":      len(due),
		"jobs":     results,
	})
}
