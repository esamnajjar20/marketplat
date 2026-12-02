package main

import (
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

	// These jobs rely on Express-owned post-commit effects (SSE/cache) or on
	// Express-side retention env, so they must keep using the API adapter.
	for _, name := range []string{
		"report:expire-ads", "report:notification-digest", "report:cleanup-notifications",
		"report:expire-service-requests", "report:demote-stale-boosts",
		"report:weekly-ad-views", "report:weekly-store-views", "report:weekly-service-views",
		"report:cleanup-failed-tasks", "report:cleanup-analytics", "report:cleanup-stories",
		"report:fraud-monitor",
	} {
		if _, ok := native[name]; ok {
			t.Errorf("job %q must not run natively in Go", name)
		}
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
