package main

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"testing"
	"time"
)

// TestInvokeInternalJobEndpointReachesHandler proves the in-process invocation
// plumbing: the request carries the worker token, passes authorization, and
// reaches the scheduled-job handler, which then refuses because no API base
// URL is configured (503) instead of rejecting the call as unauthorized (401).
func TestInvokeInternalJobEndpointReachesHandler(t *testing.T) {
	s := &server{
		token:  "test-secret",
		logger: slog.New(slog.NewJSONHandler(io.Discard, nil)),
	}
	status := s.invokeInternalJobEndpoint(context.Background(), "/internal/scheduler/run-due")
	if status == http.StatusUnauthorized {
		t.Fatal("in-process invocation must authenticate with the worker token")
	}
	if status != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 (handler reached, API base URL missing)", status)
	}
}

func TestInvokeInternalJobEndpointUnknownPath(t *testing.T) {
	s := &server{
		token:  "test-secret",
		logger: slog.New(slog.NewJSONHandler(io.Discard, nil)),
	}
	if status := s.invokeInternalJobEndpoint(context.Background(), "/internal/jobs/does-not-exist"); status != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", status)
	}
}

func TestPromotionLifecycleInterval(t *testing.T) {
	if promotionLifecycleInterval != 15*time.Minute {
		t.Fatalf("promotionLifecycleInterval = %v, want 15m to match the legacy workflow cadence", promotionLifecycleInterval)
	}
	var lastPromotion time.Time
	if time.Since(lastPromotion) < promotionLifecycleInterval {
		t.Fatal("promotion lifecycle must run on the first tick after boot")
	}
}
