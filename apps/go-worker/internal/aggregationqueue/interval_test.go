package aggregationqueue

import (
	"testing"
	"time"
)

func TestNextIntervalBacksOffWhenIdleAndResetsOnActivity(t *testing.T) {
	delay := DefaultInterval
	want := []time.Duration{40 * time.Second, 80 * time.Second, IdleMaxInterval, IdleMaxInterval}
	for i, expected := range want {
		delay = nextInterval(delay, false)
		if delay != expected {
			t.Fatalf("idle step %d = %s, want %s", i, delay, expected)
		}
	}
	if got := nextInterval(delay, true); got != DefaultInterval {
		t.Fatalf("activity must reset to %s, got %s", DefaultInterval, got)
	}
}
