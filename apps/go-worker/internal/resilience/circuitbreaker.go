package resilience

import (
	"sync"
	"time"
)

// CircuitBreaker prevents a failing downstream service from being called on
// every queue poll. It permits a single half-open probe after the cool-down.
type CircuitBreaker struct {
	mu          sync.Mutex
	threshold   int
	cooldown    time.Duration
	failures    int
	openUntil   time.Time
	probeActive bool
}

func NewCircuitBreaker(threshold int, cooldown time.Duration) *CircuitBreaker {
	if threshold < 1 {
		threshold = 1
	}
	if cooldown <= 0 {
		cooldown = time.Second
	}
	return &CircuitBreaker{threshold: threshold, cooldown: cooldown}
}

// Allow reports whether a request may be attempted. While open, exactly one
// caller is admitted as the half-open probe after the cool-down expires.
func (b *CircuitBreaker) Allow(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.openUntil.IsZero() {
		return true
	}
	if now.Before(b.openUntil) || b.probeActive {
		return false
	}
	b.probeActive = true
	return true
}

func (b *CircuitBreaker) Success() {
	b.mu.Lock()
	b.failures = 0
	b.openUntil = time.Time{}
	b.probeActive = false
	b.mu.Unlock()
}

func (b *CircuitBreaker) Failure(now time.Time) {
	b.mu.Lock()
	b.failures++
	b.probeActive = false
	if b.failures >= b.threshold {
		b.openUntil = now.Add(b.cooldown)
	}
	b.mu.Unlock()
}

// Abandon releases a half-open probe when work could not reach the protected
// dependency (for example, a database read failed before the HTTP callback).
func (b *CircuitBreaker) Abandon() {
	b.mu.Lock()
	b.probeActive = false
	b.mu.Unlock()
}

func (b *CircuitBreaker) OpenUntil() time.Time {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.openUntil
}
