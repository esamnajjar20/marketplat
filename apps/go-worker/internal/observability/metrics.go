package observability

import (
	"fmt"
	"io"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"marketplat/apps/go-worker/internal/rediswire"
)

type jobMetric struct {
	runs          uint64
	failures      uint64
	durationNs    uint64
	durationCount uint64
}

type targetMetric struct {
	sent          uint64
	failed        uint64
	durationNs    uint64
	durationCount uint64
}

var metrics = struct {
	sync.RWMutex
	jobs                               map[string]jobMetric
	outboxEventsProcessed              uint64
	outboxEventsFailed                 uint64
	fanoutPublished                    uint64
	fanoutFailed                       uint64
	fanoutDeadLettered                 uint64
	fanoutCircuitOpen                  bool
	activityInserted                   uint64
	activityInvalid                    uint64
	activityFlushFailures              uint64
	pushDispatchProcessed              uint64
	pushDispatchFailures               uint64
	notificationQueueJobsProcessed     uint64
	notificationQueueJobsFailed        uint64
	notificationQueueJobsDurationNs    uint64
	notificationQueueJobsDurationCount uint64
	notificationQueueTargets           map[string]targetMetric
}{jobs: make(map[string]jobMetric), notificationQueueTargets: make(map[string]targetMetric)}

// RecordJob records one completed API job. Job names are controlled by the
// internal route table, keeping metric label cardinality bounded.
func RecordJob(name string, success bool, duration time.Duration) {
	name = normalizeLabel(name)
	metrics.Lock()
	defer metrics.Unlock()
	current := metrics.jobs[name]
	current.runs++
	if !success {
		current.failures++
	}
	if duration > 0 {
		current.durationNs += uint64(duration.Nanoseconds())
		current.durationCount++
	}
	metrics.jobs[name] = current
}

func RecordOutboxEvent(success bool) {
	metrics.Lock()
	defer metrics.Unlock()
	if success {
		metrics.outboxEventsProcessed++
	} else {
		metrics.outboxEventsFailed++
	}
}

func RecordNotificationFanout(success bool) {
	metrics.Lock()
	defer metrics.Unlock()
	if success {
		metrics.fanoutPublished++
	} else {
		metrics.fanoutFailed++
	}
}

func RecordNotificationFanoutDeadLetter() {
	metrics.Lock()
	metrics.fanoutDeadLettered++
	metrics.Unlock()
}

func SetNotificationFanoutCircuitOpen(open bool) {
	metrics.Lock()
	metrics.fanoutCircuitOpen = open
	metrics.Unlock()
}

func RecordActivityFlush(inserted int64, invalid int, failed bool) {
	metrics.Lock()
	defer metrics.Unlock()
	if inserted > 0 {
		metrics.activityInserted += uint64(inserted)
	}
	if invalid > 0 {
		metrics.activityInvalid += uint64(invalid)
	}
	if failed {
		metrics.activityFlushFailures++
	}
}

func RecordPushDispatch(success bool) {
	metrics.Lock()
	defer metrics.Unlock()
	if success {
		metrics.pushDispatchProcessed++
	} else {
		metrics.pushDispatchFailures++
	}
}

func RecordNotificationQueueJob(success bool, duration time.Duration) {
	metrics.Lock()
	defer metrics.Unlock()
	if success {
		metrics.notificationQueueJobsProcessed++
	} else {
		metrics.notificationQueueJobsFailed++
	}
	if duration > 0 {
		metrics.notificationQueueJobsDurationNs += uint64(duration.Nanoseconds())
		metrics.notificationQueueJobsDurationCount++
	}
}

// Channel is a fixed internal value (WEB_PUSH or FCM), keeping label cardinality bounded.
func RecordNotificationQueueTarget(channel string, success bool, duration time.Duration) {
	channel = normalizeLabel(strings.ToLower(channel))
	metrics.Lock()
	defer metrics.Unlock()
	current := metrics.notificationQueueTargets[channel]
	if success {
		current.sent++
	} else {
		current.failed++
	}
	if duration > 0 {
		current.durationNs += uint64(duration.Nanoseconds())
		current.durationCount++
	}
	metrics.notificationQueueTargets[channel] = current
}

// WritePrometheus emits dependency-free Prometheus text format metrics.
func WritePrometheus(writer io.Writer) error {
	metrics.RLock()
	jobs := make(map[string]jobMetric, len(metrics.jobs))
	for name, value := range metrics.jobs {
		jobs[name] = value
	}
	outboxProcessed, outboxFailed := metrics.outboxEventsProcessed, metrics.outboxEventsFailed
	fanoutPublished, fanoutFailed, fanoutDead := metrics.fanoutPublished, metrics.fanoutFailed, metrics.fanoutDeadLettered
	fanoutCircuitOpen := metrics.fanoutCircuitOpen
	activityInserted, activityInvalid, activityFailures := metrics.activityInserted, metrics.activityInvalid, metrics.activityFlushFailures
	pushProcessed, pushFailed := metrics.pushDispatchProcessed, metrics.pushDispatchFailures
	notificationJobsProcessed := metrics.notificationQueueJobsProcessed
	notificationJobsFailed := metrics.notificationQueueJobsFailed
	notificationJobsDurationNs := metrics.notificationQueueJobsDurationNs
	notificationJobsDurationCount := metrics.notificationQueueJobsDurationCount
	notificationTargets := make(map[string]targetMetric, len(metrics.notificationQueueTargets))
	for channel, value := range metrics.notificationQueueTargets {
		notificationTargets[channel] = value
	}
	metrics.RUnlock()

	keys := make([]string, 0, len(jobs))
	for name := range jobs {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	for _, name := range keys {
		value := jobs[name]
		if _, err := fmt.Fprintf(writer, "marketplat_worker_job_runs_total{job=\"%s\"} %d\n", name, value.runs); err != nil {
			return err
		}
		if _, err := fmt.Fprintf(writer, "marketplat_worker_job_failures_total{job=\"%s\"} %d\n", name, value.failures); err != nil {
			return err
		}
		if _, err := fmt.Fprintf(writer, "marketplat_worker_job_duration_seconds_sum{job=\"%s\"} %.6f\n", name, float64(value.durationNs)/float64(time.Second)); err != nil {
			return err
		}
		if _, err := fmt.Fprintf(writer, "marketplat_worker_job_duration_seconds_count{job=\"%s\"} %d\n", name, value.durationCount); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(writer, "marketplat_outbox_events_processed_total %d\nmarketplat_outbox_events_failed_total %d\n", outboxProcessed, outboxFailed); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(writer, "marketplat_notification_fanout_completed_total %d\nmarketplat_notification_fanout_failed_total %d\nmarketplat_notification_fanout_dead_lettered_total %d\nmarketplat_notification_fanout_circuit_open %d\n", fanoutPublished, fanoutFailed, fanoutDead, boolMetric(fanoutCircuitOpen)); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(writer, "marketplat_activity_rows_inserted_total %d\nmarketplat_activity_rows_dead_lettered_total %d\nmarketplat_activity_flush_failures_total %d\n", activityInserted, activityInvalid, activityFailures); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(writer, "marketplat_push_dispatches_processed_total %d\nmarketplat_push_dispatches_failed_total %d\n", pushProcessed, pushFailed); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(writer, "marketplat_notification_queue_jobs_processed_total %d\nmarketplat_notification_queue_jobs_failed_total %d\nmarketplat_notification_queue_job_duration_seconds_sum %.6f\nmarketplat_notification_queue_job_duration_seconds_count %d\n", notificationJobsProcessed, notificationJobsFailed, float64(notificationJobsDurationNs)/float64(time.Second), notificationJobsDurationCount); err != nil {
		return err
	}
	targetChannels := make([]string, 0, len(notificationTargets))
	for channel := range notificationTargets {
		targetChannels = append(targetChannels, channel)
	}
	sort.Strings(targetChannels)
	for _, channel := range targetChannels {
		value := notificationTargets[channel]
		if _, err := fmt.Fprintf(writer, "marketplat_notification_queue_targets_sent_total{channel=\"%s\"} %d\nmarketplat_notification_queue_targets_failed_total{channel=\"%s\"} %d\nmarketplat_notification_queue_target_duration_seconds_sum{channel=\"%s\"} %.6f\nmarketplat_notification_queue_target_duration_seconds_count{channel=\"%s\"} %d\n", channel, value.sent, channel, value.failed, channel, float64(value.durationNs)/float64(time.Second), channel, value.durationCount); err != nil {
			return err
		}
	}
	redisStats := rediswire.Snapshot()
	if _, err := fmt.Fprintf(writer, "marketplat_redis_dials_total %d\nmarketplat_redis_dial_errors_total %d\nmarketplat_redis_stale_connections_discarded_total %d\nmarketplat_redis_reconnects_total %d\nmarketplat_redis_command_errors_total %d\n", redisStats.Dials, redisStats.DialErrors, redisStats.StaleDiscarded, redisStats.Reconnects, redisStats.CommandErrors); err != nil {
		return err
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	_, err := fmt.Fprintf(writer,
		"go_goroutines %d\ngo_gomaxprocs %d\ngo_memstats_alloc_bytes %d\ngo_memstats_heap_inuse_bytes %d\ngo_memstats_heap_idle_bytes %d\ngo_memstats_sys_bytes %d\ngo_memstats_gc_count %d\n",
		runtime.NumGoroutine(), runtime.GOMAXPROCS(0), mem.Alloc, mem.HeapInuse, mem.HeapIdle, mem.Sys, mem.NumGC)
	return err
}

func normalizeLabel(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 80 {
		value = value[:80]
	}
	value = strings.ReplaceAll(value, `\`, `\\`)
	value = strings.ReplaceAll(value, `"`, `\"`)
	value = strings.ReplaceAll(value, "\n", "_")
	if value == "" {
		return "unknown"
	}
	return value
}

func boolMetric(value bool) int {
	if value {
		return 1
	}
	return 0
}
