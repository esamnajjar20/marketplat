package fraudmonitor

import "testing"

func TestValidateScheduledFor(t *testing.T) {
	valid := []string{"2026-12-06", "2024-02-29", "1999-01-01"}
	for _, value := range valid {
		if err := validateScheduledFor(value); err != nil {
			t.Errorf("validateScheduledFor(%q) returned %v, want nil", value, err)
		}
	}
	invalid := []string{"", "2026-13-01", "2026-02-30", "2023-02-29", "2026-1-1", "2026-12-6", "not-a-date", "2026-12-06T00:00:00Z", " 2026-12-06"}
	for _, value := range invalid {
		if err := validateScheduledFor(value); err == nil {
			t.Errorf("validateScheduledFor(%q) returned nil, want error", value)
		}
	}
}

func TestRunScheduledRequiresValidInputs(t *testing.T) {
	if _, err := RunScheduled(t.Context(), nil, "2026-12-06"); err == nil {
		t.Error("RunScheduled with a nil database must fail")
	}
	if _, err := RunScheduled(t.Context(), nil, "not-a-date"); err == nil {
		t.Error("RunScheduled with an invalid scheduledFor must fail")
	}
	if _, err := PruneHistory(t.Context(), nil); err == nil {
		t.Error("PruneHistory with a nil database must fail")
	}
}
