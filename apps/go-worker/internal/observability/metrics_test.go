package observability

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestWritePrometheusIncludesWorkerCountersAndRuntimeMetrics(t *testing.T) {
	RecordJob("activity buffer flush", false, 1500*time.Millisecond)
	RecordOutboxEvent(true)
	RecordNotificationFanout(false)
	SetNotificationFanoutCircuitOpen(true)
	RecordActivityFlush(12, 2, true)
	RecordPushDispatch(true)

	var output bytes.Buffer
	if err := WritePrometheus(&output); err != nil {
		t.Fatalf("WritePrometheus returned error: %v", err)
	}
	for _, expected := range []string{
		`marketplat_worker_job_runs_total{job="activity buffer flush"}`,
		`marketplat_worker_job_failures_total{job="activity buffer flush"}`,
		`marketplat_outbox_events_processed_total`,
		`marketplat_notification_fanout_failed_total`,
		`marketplat_notification_fanout_circuit_open 1`,
		`marketplat_activity_rows_inserted_total`,
		`marketplat_activity_rows_dead_lettered_total`,
		`marketplat_push_dispatches_processed_total`,
		`marketplat_redis_reconnects_total`,
		`marketplat_redis_stale_connections_discarded_total`,
		`go_goroutines`,
	} {
		if !strings.Contains(output.String(), expected) {
			t.Errorf("metrics output missing %q", expected)
		}
	}
}
