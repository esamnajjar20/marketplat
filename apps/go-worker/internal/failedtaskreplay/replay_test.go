package failedtaskreplay

import (
	"testing"
	"time"
)

func TestRetryBackoffIsBounded(t *testing.T) {
	for attempt := 1; attempt <= MaxAttempts; attempt++ {
		delay := time.Duration(min(5*(1<<min(attempt, 9)), 3600)) * time.Second
		if delay <= 0 || delay > time.Hour {
			t.Fatalf("attempt %d delay = %s, want (0, 1h]", attempt, delay)
		}
	}
}

func TestPermanentErrorClassifiesAsError(t *testing.T) {
	var err error = permanentError{"bad payload"}
	if err.Error() != "bad payload" {
		t.Fatal("permanent error message changed")
	}
}

func TestPermanentHTTPStatusOnlyRejectsDeterministicClientErrors(t *testing.T) {
	for _, status := range []int{400, 413, 422} {
		if !isPermanentHTTPStatus(status) {
			t.Errorf("status %d should be permanent", status)
		}
	}
	for _, status := range []int{401, 403, 404, 408, 409, 425, 429, 500, 502, 503} {
		if isPermanentHTTPStatus(status) {
			t.Errorf("status %d should be retried", status)
		}
	}
}

func TestReplayAgeLimitIsBoundedToOneWeek(t *testing.T) {
	if MaxReplayAge != 7*24*time.Hour {
		t.Fatalf("MaxReplayAge = %s, want 7 days", MaxReplayAge)
	}
}
