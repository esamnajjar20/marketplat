package resilience

import (
	"testing"
	"time"
)

func TestCircuitBreakerOpensAndAllowsOneHalfOpenProbe(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	breaker := NewCircuitBreaker(2, 30*time.Second)
	if !breaker.Allow(now) || !breaker.Allow(now) {
		t.Fatal("closed circuit must allow requests")
	}
	breaker.Failure(now)
	breaker.Failure(now)
	if breaker.Allow(now.Add(29 * time.Second)) {
		t.Fatal("open circuit must reject requests during cooldown")
	}
	probeAt := now.Add(30 * time.Second)
	if !breaker.Allow(probeAt) {
		t.Fatal("circuit must admit a half-open probe after cooldown")
	}
	if breaker.Allow(probeAt) {
		t.Fatal("only one half-open probe may be in flight")
	}
	breaker.Success()
	if !breaker.Allow(probeAt) {
		t.Fatal("successful probe must close the circuit")
	}
}

func TestCircuitBreakerReopensAfterFailedProbe(t *testing.T) {
	now := time.Now()
	breaker := NewCircuitBreaker(1, time.Minute)
	breaker.Failure(now)
	if !breaker.Allow(now.Add(time.Minute)) {
		t.Fatal("expected half-open probe")
	}
	breaker.Failure(now.Add(time.Minute))
	if breaker.Allow(now.Add(2*time.Minute - time.Nanosecond)) {
		t.Fatal("failed half-open probe must reopen the circuit")
	}
}
