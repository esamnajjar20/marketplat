package main

import (
	"context"
	"errors"
	"net/http"
	"time"

	"marketplat/apps/go-worker/internal/webhookdelivery"
)

const webhookReadyRetryDelay = 10 * time.Second

func (s *server) runWebhookDeliveryWorker(ctx context.Context) {
	worker := webhookdelivery.New(s.db, s.logger, webhookdelivery.Config{
		URL: s.webhookURL, Secret: s.webhookSecret,
	})
	for ctx.Err() == nil {
		readyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		readyErr := worker.CheckReady(readyCtx)
		cancel()
		if readyErr == nil {
			break
		}
		s.logger.Warn("webhook delivery worker is not ready; delivery remains queued", "error", readyErr)
		select {
		case <-ctx.Done():
			return
		case <-time.After(webhookReadyRetryDelay):
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.webhookWorkerActive.Store(true)
	defer s.webhookWorkerActive.Store(false)
	if err := worker.Run(ctx); err != nil && !errors.Is(err, context.Canceled) && ctx.Err() == nil {
		s.logger.Error("webhook delivery worker exited unexpectedly; durable deliveries remain queued", "error", err)
	}
}

func (s *server) webhookDeliveryStatus(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !s.webhookEnabled {
		writeJSON(w, http.StatusOK, map[string]any{
			"enabled": false,
			"active":  false,
			"reason":  "GO_WORKER_WEBHOOK_URL and GO_WORKER_WEBHOOK_SECRET are not configured",
		})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	status, err := webhookdelivery.ReadStatus(ctx, s.db)
	if err != nil {
		s.logger.Warn("webhook delivery status query failed", "error", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "webhook delivery status unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":            true,
		"active":             s.webhookWorkerActive.Load(),
		"endpointConfigured": true,
		"queue":              status,
		"maxAttempts":        webhookdelivery.MaxAttempts,
	})
}
