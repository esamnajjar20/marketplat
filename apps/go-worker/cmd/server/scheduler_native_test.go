package main

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"marketplat/apps/go-worker/internal/scheduler"
)

func TestNativeScheduledJobsAreKnownAndGuarded(t *testing.T) {
	s := &server{}
	native := s.nativeScheduledJobs()

	defined := map[string]bool{}
	for _, def := range scheduler.Definitions() {
		defined[def.Name] = true
	}
	for name, job := range native {
		if !defined[name] {
			t.Errorf("native job %q is not a scheduler definition", name)
		}
		if job.lockID == 0 || job.run == nil || job.timeout <= 0 || job.label == "" {
			t.Errorf("native job %q is incompletely configured", name)
		}
	}

	// All scheduled tasks that have a Go implementation and an established
	// shared advisory lock must execute natively rather than spawn Node child jobs.
	for _, name := range []string{
		"report:expire-ads", "report:notification-digest", "report:cleanup-notifications",
		"report:expire-service-requests", "report:demote-stale-boosts",
		"report:weekly-ad-views", "report:weekly-store-views", "report:weekly-service-views",
		"report:cleanup-analytics", "report:cleanup-failed-tasks", "report:cleanup-stories",
		"report:cleanup-tokens", "report:seller-response-metrics", "report:expire-open-requests",
		"report:cleanup-media-assets", "report:appointment-reminders",
		"report:admin-stats-snapshot", "report:admin-trend-snapshot", "report:counter-reconciliation",
		"report:conversation-retention", "report:coupon-expiry", "report:marketplace-order-expiry",
	} {
		if _, ok := native[name]; !ok {
			t.Errorf("expected Go-native scheduled job %q", name)
		}
	}
	if _, ok := native["report:fraud-monitor"]; ok {
		t.Error("fraud-monitor runs natively in invokeScheduledJob with its moderation-history contract (claim, snapshots, prune); the lock-only native map has no scheduledFor and would bypass history")
	}
}

func TestAdminSnapshotWorkersAreOptIn(t *testing.T) {
	s := &server{}
	jobs := s.nativeScheduledJobs()
	for _, name := range []string{"report:admin-stats-snapshot", "report:admin-trend-snapshot"} {
		job := jobs[name]
		if job.ready == nil || job.ready() {
			t.Fatalf("%s should be delegated while snapshots are disabled", name)
		}
	}
	s.adminStatsSnapshotEnabled = true
	jobs = s.nativeScheduledJobs()
	for _, name := range []string{"report:admin-stats-snapshot", "report:admin-trend-snapshot"} {
		if !jobs[name].ready() {
			t.Fatalf("%s should be native when explicitly enabled", name)
		}
	}
	if jobs["report:admin-stats-snapshot"].lockID == jobs["report:admin-trend-snapshot"].lockID {
		t.Fatal("admin stats and trend snapshots must use distinct advisory locks")
	}
}

func TestDisabledAdminSnapshotsAreSkippedWithoutExpressFallback(t *testing.T) {
	s := &server{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	for _, name := range []string{"report:admin-stats-snapshot", "report:admin-trend-snapshot"} {
		handled, err := s.runNativeScheduledJob(context.Background(), name, "2026-12-02")
		if err != nil || !handled {
			t.Fatalf("disabled Go-only job %s should be deliberately skipped, handled=%v err=%v", name, handled, err)
		}
	}
}

func TestMarketplaceOrderExpirySkipsWhenTTLDisabled(t *testing.T) {
	// MARKETPLACE_ORDER_PENDING_TTL_HOURS=0 disables pending-order expiry
	// deliberately. The Express adapter implements no script for this job, so
	// the scheduler must record a deliberate skip instead of delegating (which
	// surfaced as an HTTP 400 from the API execution adapter every tick).
	s := &server{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	job := s.nativeScheduledJobs()["report:marketplace-order-expiry"]
	if job.ready == nil || job.ready() {
		t.Fatal("marketplace order expiry must not be ready when TTL is zero")
	}
	if !job.skipWhenNotReady || !job.goOnly {
		t.Fatal("marketplace order expiry has no Express adapter; it must skip when disabled and never delegate")
	}
	handled, err := s.runNativeScheduledJob(context.Background(), "report:marketplace-order-expiry", "2026-12-06")
	if err != nil || !handled {
		t.Fatalf("disabled marketplace order expiry should be deliberately skipped, handled=%v err=%v", handled, err)
	}
}

func TestNativeMediaCleanupRequiresCloudinary(t *testing.T) {
	s := &server{}
	job := s.nativeScheduledJobs()["report:cleanup-media-assets"]
	if job.ready == nil || job.ready() {
		t.Fatal("media cleanup must be delegated when Cloudinary is not configured")
	}
}

func TestNativeAppointmentRemindersIsOptIn(t *testing.T) {
	s := &server{pushDispatchEnabled: true, apiBaseURL: "https://api.example.test"}
	job, ok := s.nativeScheduledJobs()["report:appointment-reminders"]
	if !ok || job.ready == nil {
		t.Fatal("appointment reminders must be a gated native job")
	}
	t.Setenv("GO_WORKER_APPOINTMENT_REMINDERS_ENABLED", "")
	if job.ready() {
		t.Fatal("must stay delegated to Express unless explicitly enabled")
	}
	t.Setenv("GO_WORKER_APPOINTMENT_REMINDERS_ENABLED", "true")
	if !job.ready() {
		t.Fatal("must be ready when enabled with push dispatch and API URL")
	}
	s.pushDispatchEnabled = false
	if job.ready() {
		t.Fatal("must stay delegated when the Go push-dispatch worker is off")
	}
}

func TestNativeAnalyticsRetentionRequiresSharedRetentionConfig(t *testing.T) {
	s := &server{}
	job := s.nativeScheduledJobs()["report:cleanup-analytics"]
	if job.ready == nil || job.ready() {
		t.Fatal("analytics retention must be delegated without validated retention/batch configuration")
	}
	s.retentionDays = 90
	s.batchSize = 5000
	if !job.ready() {
		t.Fatal("analytics retention should be native when the shared config is present")
	}
	if job.lockID != analyticsRetentionLockID {
		t.Fatalf("analytics retention lock = %d, want %d", job.lockID, analyticsRetentionLockID)
	}
}

func TestNativeStoryCleanupRequiresCloudinary(t *testing.T) {
	s := &server{}
	job := s.nativeScheduledJobs()["report:cleanup-stories"]
	if job.ready == nil || job.ready() {
		t.Fatal("story cleanup must be delegated when Cloudinary is not configured")
	}
	if job.lockID != storyCleanupLockID {
		t.Fatalf("story cleanup lock = %d, want %d", job.lockID, storyCleanupLockID)
	}
}

func TestNativeFailedTaskRetentionRequiresConfiguredPolicy(t *testing.T) {
	s := &server{}
	job := s.nativeScheduledJobs()["report:cleanup-failed-tasks"]
	if job.ready == nil || job.ready() {
		t.Fatal("failed-task retention must be delegated without a validated retention policy")
	}
	s.failedTaskRetentionDays = 30
	if !job.ready() {
		t.Fatal("failed-task retention should be native when its policy is configured")
	}
	if job.lockID != failedTaskRetentionLockID {
		t.Fatalf("failed-task retention lock = %d, want %d", job.lockID, failedTaskRetentionLockID)
	}
}
