package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"time"
)

// promotionLifecycleInterval matches the cadence of the legacy
// promotion-lifecycle GitHub workflow (every 15 minutes).
const promotionLifecycleInterval = 15 * time.Minute

// runInternalSchedulerWorker triggers the worker's own scheduled-job
// entrypoints on an in-process timer, so daily maintenance no longer depends
// on an external cron caller. It is opt-in (GO_WORKER_INTERNAL_SCHEDULER_ENABLED)
// and safe beside the GitHub workflows: the durable scheduled_job_runs ledger
// dedupes daily jobs across callers, and every job still takes its PostgreSQL
// advisory lock, so an overlapping GitHub Actions run cannot double-execute.
func (s *server) runInternalSchedulerWorker(ctx context.Context) {
	ticker := time.NewTicker(s.internalSchedulerInterval)
	defer ticker.Stop()
	var lastPromotion time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.invokeInternalJobEndpoint(ctx, "/internal/scheduler/run-due")
			s.invokeInternalJobEndpoint(ctx, "/internal/scheduler/run-sales-notifications")
			if time.Since(lastPromotion) >= promotionLifecycleInterval {
				lastPromotion = time.Now()
				s.invokeInternalJobEndpoint(ctx, "/internal/jobs/promotion-lifecycle")
			}
		}
	}
}

// invokeInternalJobEndpoint calls one of the worker's authenticated job
// handlers in-process through the same route table the HTTP server uses, so
// authorization, locking, and observability stay identical to an external
// invocation. It returns the handler's status code.
func (s *server) invokeInternalJobEndpoint(ctx context.Context, path string) int {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}"))
	req = req.WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.token)
	recorder := httptest.NewRecorder()
	s.routes().ServeHTTP(recorder, req)
	result := recorder.Result()
	body, _ := io.ReadAll(io.LimitReader(result.Body, 512))
	_ = result.Body.Close()
	if result.StatusCode >= http.StatusBadRequest {
		s.logger.Warn("internal scheduler invocation failed", "path", path, "status", result.StatusCode, "body", strings.TrimSpace(string(body)))
		return result.StatusCode
	}
	s.logger.Info("internal scheduler invocation completed", "path", path, "status", result.StatusCode)
	return result.StatusCode
}
