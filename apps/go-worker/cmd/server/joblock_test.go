package main

import (
	"testing"

	"marketplat/apps/go-worker/internal/activitybuffer"
	"marketplat/apps/go-worker/internal/analyticsbuffer"
	"marketplat/apps/go-worker/internal/viewsbuffer"
)

func TestIsEmptyBufferFlushResult(t *testing.T) {
	tests := []struct {
		name   string
		result any
		empty  bool
	}{
		{name: "empty activity", result: activitybuffer.Result{}, empty: true},
		{name: "activity processed rows", result: activitybuffer.Result{Inserted: 1}},
		{name: "empty analytics", result: analyticsbuffer.Result{}, empty: true},
		{name: "analytics backlog", result: analyticsbuffer.Result{Backlog: 1}},
		{name: "empty views", result: viewsbuffer.Result{}, empty: true},
		{name: "views applied", result: viewsbuffer.Result{ViewsApplied: 1}},
		{name: "unrelated result", result: map[string]int{"count": 0}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := isEmptyBufferFlushResult(test.result); got != test.empty {
				t.Fatalf("isEmptyBufferFlushResult(%T) = %v, want %v", test.result, got, test.empty)
			}
		})
	}
}
