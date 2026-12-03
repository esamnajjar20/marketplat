package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"sync"
	"time"

	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/rediswire"
)

const (
	serviceName         = "marketplat-go-worker"
	dependencyProbeTime = 1500 * time.Millisecond
)

func (s *server) health(w http.ResponseWriter, r *http.Request) {
	// A single-connection Aiven pool may have its only connection checked out
	// by a long-running job. Do not make the platform restart a healthy worker
	// merely because the DB connection is busy; the job itself owns and checks
	// that connection. Probe PostgreSQL whenever a spare connection is available.
	stats := s.db.Stats()
	if stats.MaxOpenConnections > 0 && stats.InUse >= stats.MaxOpenConnections {
		writeJSON(w, http.StatusOK, map[string]string{"status": "busy", "service": serviceName})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.PingContext(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unhealthy"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": serviceName})
}

// readyz reports whether the enabled background consumers have completed their
// dependency/schema checks. Keep this stricter than /healthz: Render liveness
// should not restart a worker merely because an optional integration is down.
func (s *server) readyz(w http.ResponseWriter, r *http.Request) {
	dependencies := map[string]string{
		"postgres":            "unhealthy",
		"outbox":              "disabled",
		"emailOutbox":         "disabled",
		"notificationQueue":   "disabled",
		"nativeEmailFallback": "disabled",
		"pushDispatch":        "disabled",
		"webhooks":            "disabled",
	}
	ready := true
	if s.db == nil {
		ready = false
	} else {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		err := s.db.PingContext(ctx)
		cancel()
		if err != nil {
			ready = false
		} else {
			dependencies["postgres"] = "ready"
		}
	}

	if s.outboxEnabled {
		dependencies["outbox"] = "starting"
		if s.outboxWorkerActive.Load() {
			dependencies["outbox"] = "ready"
		} else {
			ready = false
		}
	}
	if s.emailOutboxEnabled {
		dependencies["emailOutbox"] = "starting"
		if s.emailOutboxWorkerActive.Load() {
			dependencies["emailOutbox"] = "ready"
		} else {
			ready = false
		}
	}
	if s.notificationQueueEnabled {
		dependencies["notificationQueue"] = "starting"
		if s.notificationQueueWorkerActive.Load() {
			dependencies["notificationQueue"] = "ready"
		} else {
			ready = false
		}
	}
	if s.nativeEmailFallbackEnabled {
		dependencies["nativeEmailFallback"] = "starting"
		if s.nativeEmailFallbackActive.Load() {
			dependencies["nativeEmailFallback"] = "ready"
		} else if s.nativeEmailFallbackExpressFallback.Load() {
			dependencies["nativeEmailFallback"] = "express_fallback"
		} else {
			ready = false
		}
	}

	if s.pushDispatchEnabled {
		dependencies["pushDispatch"] = "starting"
		if s.pushDispatchActive.Load() {
			dependencies["pushDispatch"] = "ready"
		} else {
			ready = false
		}
	}
	if s.webhookEnabled {
		dependencies["webhooks"] = "starting"
		if s.webhookWorkerActive.Load() {
			dependencies["webhooks"] = "ready"
		} else {
			ready = false
		}
	}

	statusCode := http.StatusOK
	status := "ready"
	if !ready {
		statusCode = http.StatusServiceUnavailable
		status = "not_ready"
	}
	writeJSON(w, statusCode, map[string]any{
		"status":       status,
		"service":      serviceName,
		"dependencies": dependencies,
	})
}

// prometheusMetrics exposes low-cardinality worker counters and queue gauges.
// It is token-protected because it includes internal workload characteristics.
func (s *server) prometheusMetrics(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	if err := observability.WritePrometheus(w); err != nil {
		s.logger.Warn("write Prometheus worker metrics failed", "error", err)
		return
	}
	if s.db == nil {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	defer cancel()
	var pending, fanoutPending, fanoutDeadLettered, pushPending int64
	var oldestPendingSeconds, oldestFanoutSeconds int64
	err := s.db.QueryRowContext(ctx, `
		SELECT
		  (SELECT COUNT(*) FROM "outbox_events"
		   WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL),
		  (SELECT COUNT(*) FROM "outbox_events"
		   WHERE "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
		     AND "notificationFanoutDeadLetterAt" IS NULL),
		  (SELECT COUNT(*) FROM "outbox_events"
		   WHERE "notificationFanoutDeadLetterAt" IS NOT NULL),
		  COALESCE((SELECT EXTRACT(EPOCH FROM (NOW() - MIN("createdAt")))::bigint
		   FROM "outbox_events" WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL), 0),
		  COALESCE((SELECT EXTRACT(EPOCH FROM (NOW() - MIN("processedAt")))::bigint
		   FROM "outbox_events" WHERE "processedAt" IS NOT NULL
		     AND "notificationsPublishedAt" IS NULL
		     AND "notificationFanoutDeadLetterAt" IS NULL), 0)
	`).Scan(&pending, &fanoutPending, &fanoutDeadLettered, &oldestPendingSeconds, &oldestFanoutSeconds)
	if err != nil {
		s.logger.Debug("query Outbox metrics failed", "error", err)
	} else {
		_, _ = fmt.Fprintf(w, "marketplat_outbox_pending %d\nmarketplat_notification_fanout_pending %d\nmarketplat_notification_fanout_dead_lettered %d\nmarketplat_outbox_oldest_pending_seconds %d\nmarketplat_notification_fanout_oldest_pending_seconds %d\n", pending, fanoutPending, fanoutDeadLettered, oldestPendingSeconds, oldestFanoutSeconds)
	}
	var pushDead, pushExpiredDispatchLeases, pushOldestPendingSeconds int64
	var pushTargetPending, pushTargetFailed, pushExpiredTargetLeases int64
	err = s.db.QueryRowContext(ctx, `
		SELECT
		  (SELECT COUNT(*) FROM "notification_push_dispatches" WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL),
		  (SELECT COUNT(*) FROM "notification_push_dispatches" WHERE "deadLetterAt" IS NOT NULL),
		  COALESCE((SELECT EXTRACT(EPOCH FROM (NOW() - MIN("createdAt")))::bigint
		    FROM "notification_push_dispatches" WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL), 0),
		  (SELECT COUNT(*) FROM "notification_push_dispatches" WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL
		    AND "lockedAt" < NOW() - INTERVAL '120 seconds'),
		  (SELECT COUNT(*) FROM "notification_push_delivery_targets" WHERE "status" = 'PENDING'),
		  (SELECT COUNT(*) FROM "notification_push_delivery_targets" WHERE "status" = 'FAILED'),
		  (SELECT COUNT(*) FROM "notification_push_delivery_targets" WHERE "status" = 'PENDING'
		    AND "lockedAt" < NOW() - INTERVAL '120 seconds')
	`).Scan(&pushPending, &pushDead, &pushOldestPendingSeconds, &pushExpiredDispatchLeases,
		&pushTargetPending, &pushTargetFailed, &pushExpiredTargetLeases)
	if err == nil {
		_, _ = fmt.Fprintf(w, "marketplat_push_dispatch_pending %d\nmarketplat_push_dispatch_dead_lettered %d\nmarketplat_push_dispatch_oldest_pending_seconds %d\nmarketplat_push_dispatch_expired_leases %d\nmarketplat_push_delivery_targets_pending %d\nmarketplat_push_delivery_targets_failed %d\nmarketplat_push_delivery_targets_expired_leases %d\n", pushPending, pushDead, pushOldestPendingSeconds, pushExpiredDispatchLeases, pushTargetPending, pushTargetFailed, pushExpiredTargetLeases)
	} else {
		s.logger.Debug("query push dispatch metrics failed", "error", err)
	}
	if s.notificationQueueEnabled {
		var queuePending, queueDead, queueOldestPendingSeconds int64
		var queueExpiredJobLeases, queueTargetPending, queueTargetFailed, queueExpiredTargetLeases int64
		var queuePendingAverageAttempts float64
		queueErr := s.db.QueryRowContext(ctx, `
			SELECT
			  (SELECT COUNT(*) FROM "go_notification_jobs" WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL),
			  (SELECT COUNT(*) FROM "go_notification_jobs" WHERE "deadLetterAt" IS NOT NULL),
			  COALESCE((SELECT EXTRACT(EPOCH FROM (NOW() - MIN("createdAt")))::bigint
			    FROM "go_notification_jobs" WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL), 0),
			  (SELECT COUNT(*) FROM "go_notification_jobs" WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL
			    AND "lockedAt" < NOW() - INTERVAL '10 minutes'),
			  (SELECT COUNT(*) FROM "go_notification_delivery_targets" WHERE "status" = 'PENDING'),
			  (SELECT COUNT(*) FROM "go_notification_delivery_targets" WHERE "status" = 'FAILED'),
			  (SELECT COUNT(*) FROM "go_notification_delivery_targets" WHERE "status" = 'PENDING'
			    AND "lockedAt" < NOW() - INTERVAL '10 minutes'),
			  COALESCE((SELECT AVG("attempts") FROM "go_notification_jobs"
			    WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL), 0)
		`).Scan(&queuePending, &queueDead, &queueOldestPendingSeconds, &queueExpiredJobLeases,
			&queueTargetPending, &queueTargetFailed, &queueExpiredTargetLeases, &queuePendingAverageAttempts)
		if queueErr == nil {
			_, _ = fmt.Fprintf(w, "marketplat_notification_queue_pending_jobs %d\nmarketplat_notification_queue_dead_letter_jobs %d\nmarketplat_notification_queue_oldest_pending_seconds %d\nmarketplat_notification_queue_expired_job_leases %d\nmarketplat_notification_queue_pending_targets %d\nmarketplat_notification_queue_failed_targets %d\nmarketplat_notification_queue_expired_target_leases %d\nmarketplat_notification_queue_pending_average_attempts %.3f\n", queuePending, queueDead, queueOldestPendingSeconds, queueExpiredJobLeases, queueTargetPending, queueTargetFailed, queueExpiredTargetLeases, queuePendingAverageAttempts)
		} else {
			s.logger.Debug("query Go notification queue metrics failed", "error", queueErr)
		}
	}
	if s.webhookEnabled {
		var webhookPending, webhookProcessing, webhookDead int64
		var webhookOldestPendingSeconds int64
		err := s.db.QueryRowContext(ctx, `
			SELECT
			  (SELECT COUNT(*) FROM "webhook_deliveries" WHERE "status" = 'PENDING'),
			  (SELECT COUNT(*) FROM "webhook_deliveries" WHERE "status" = 'PROCESSING'),
			  (SELECT COUNT(*) FROM "webhook_deliveries" WHERE "status" = 'DEAD'),
			  COALESCE((SELECT EXTRACT(EPOCH FROM (NOW() - MIN("createdAt")))::bigint
			    FROM "webhook_deliveries" WHERE "status" = 'PENDING'), 0)
		`).Scan(&webhookPending, &webhookProcessing, &webhookDead, &webhookOldestPendingSeconds)
		if err != nil {
			s.logger.Debug("query webhook delivery metrics failed", "error", err)
		} else {
			_, _ = fmt.Fprintf(w, "marketplat_webhook_delivery_pending %d\nmarketplat_webhook_delivery_processing %d\nmarketplat_webhook_delivery_dead %d\nmarketplat_webhook_delivery_oldest_pending_seconds %d\n", webhookPending, webhookProcessing, webhookDead, webhookOldestPendingSeconds)
		}
	}
	if s.recommendationIndexEnabled {
		var indexedPairs int64
		var fresh bool
		err := s.db.QueryRowContext(ctx, `
			SELECT "indexedPairs",
			       "refreshedAt" IS NOT NULL
			         AND "refreshedAt" >= NOW() - INTERVAL '30 minutes'
			         AND "refreshedAt" <= NOW()
			FROM "recommendation_affinity_index_state"
			WHERE "singletonId" = 1
		`).Scan(&indexedPairs, &fresh)
		freshValue := 0
		if err != nil {
			s.logger.Debug("query recommendation affinity index metrics failed", "error", err)
		} else if fresh {
			freshValue = 1
		}
		// Emit a stale/zero sample on failure so dashboards and alerts do not
		// silently lose the series when the state table is unavailable.
		_, _ = fmt.Fprintf(w, "marketplat_recommendation_affinity_index_pairs %d\nmarketplat_recommendation_affinity_index_fresh %d\n", indexedPairs, freshValue)
	}
	stats := s.db.Stats()
	_, _ = fmt.Fprintf(w, "marketplat_database_pool_open_connections %d\nmarketplat_database_pool_in_use_connections %d\nmarketplat_database_pool_idle_connections %d\nmarketplat_database_pool_max_open_connections %d\nmarketplat_database_pool_wait_count_total %d\nmarketplat_database_pool_wait_duration_seconds_total %.6f\n",
		stats.OpenConnections, stats.InUse, stats.Idle, stats.MaxOpenConnections, stats.WaitCount, stats.WaitDuration.Seconds())

	// Redis queue gauges are best-effort so a Redis outage does not suppress the
	// already collected process/database metrics.
	redisCtx, redisCancel := context.WithTimeout(r.Context(), 700*time.Millisecond)
	defer redisCancel()
	if s.redisPool == nil {
		_, _ = fmt.Fprintln(w, "marketplat_redis_metrics_up 0")
		return
	}
	conn, acquireErr := s.redisPool.Acquire(redisCtx)
	if acquireErr != nil {
		s.logger.Debug("acquire Redis connection for metrics failed", "error", acquireErr)
		_, _ = fmt.Fprintln(w, "marketplat_redis_metrics_up 0")
		return
	}
	healthy := true
	for _, gauge := range []struct{ metric, command, key string }{
		{metric: "marketplat_activity_buffer_pending", command: "LLEN", key: "activity_buffer:pending"},
		{metric: "marketplat_activity_buffer_inflight", command: "HLEN", key: "activity_buffer:inflight"},
		{metric: "marketplat_activity_buffer_dead_letter", command: "HLEN", key: "activity_buffer:dead_letter"},
		{metric: "marketplat_views_buffer_inflight", command: "HLEN", key: "views_buffer:inflight"},
	} {
		value, commandErr := conn.Do(redisCtx, gauge.command, gauge.key)
		count, ok := value.(int64)
		if commandErr != nil || !ok {
			healthy = false
			s.logger.Debug("collect Redis queue metric failed", "metric", gauge.metric, "error", commandErr)
			continue
		}
		_, _ = fmt.Fprintf(w, "%s %d\n", gauge.metric, count)
	}
	s.redisPool.Release(conn, healthy)
	if healthy {
		_, _ = fmt.Fprintln(w, "marketplat_redis_metrics_up 1")
	} else {
		_, _ = fmt.Fprintln(w, "marketplat_redis_metrics_up 0")
	}
}

// databaseReadiness reports which migrations/tables each worker feature needs.
type databaseReadiness struct {
	database                    string
	viewBatchLedger             string
	schedulerLedger             string
	analyticsRollups            string
	searchSuggestionIndex       string
	recommendationAffinityIndex string
	inventoryMonitoring         string
	fraudMonitoring             string
	mediaCleanupQueue           string
	webhookDeliveryQueue        string
}

func readyOrMissing(ok bool) string {
	if ok {
		return "ready"
	}
	return "missing"
}

// probeDatabaseReadiness checks, in one catalogue query, that the tables and
// indexes each feature relies on exist. Without a database every field keeps
// its "unhealthy"/"unknown" default.
func (s *server) probeDatabaseReadiness(parent context.Context) databaseReadiness {
	result := databaseReadiness{
		database: "unhealthy", viewBatchLedger: "unknown", schedulerLedger: "unknown",
		analyticsRollups: "unknown", searchSuggestionIndex: "unknown", recommendationAffinityIndex: "unknown", inventoryMonitoring: "unknown",
		fraudMonitoring: "unknown", mediaCleanupQueue: "unknown", webhookDeliveryQueue: "unknown",
	}
	if s.db == nil {
		return result
	}
	ctx, cancel := context.WithTimeout(parent, dependencyProbeTime)
	defer cancel()

	var viewBatchLedger, schedulerLedger, rollupTable, rollupDays, searchView, searchState bool
	var productsTable, storesTable, sellerProfilesTable, usersTable, adsTable, analyticsEventsTable, stockMovementsTable, salesEventsTable, notificationsTable, pushDispatchesTable, mediaCleanupTable, webhookDeliveriesTable, reportsTable, fraudSignalsTable, fraudReportIndex, fraudHistoryRuns, fraudHistoryChecks bool
	err := s.db.QueryRowContext(ctx, `
		SELECT to_regclass('view_buffer_flush_batches') IS NOT NULL,
		       to_regclass('scheduled_job_runs') IS NOT NULL,
		       to_regclass('analytics_event_daily_rollups') IS NOT NULL,
		       to_regclass('analytics_rollup_days') IS NOT NULL,
		       to_regclass('search_suggestions_mv') IS NOT NULL,
		       to_regclass('search_suggestion_index_state') IS NOT NULL,
		       to_regclass('products') IS NOT NULL,
		       to_regclass('store_details') IS NOT NULL,
		       to_regclass('seller_profiles') IS NOT NULL,
		       to_regclass('users') IS NOT NULL,
		       to_regclass('ads') IS NOT NULL,
		       to_regclass('analytics_events') IS NOT NULL,
		       to_regclass('stock_movements') IS NOT NULL,
		       to_regclass('sales_automation_events') IS NOT NULL,
		       to_regclass('notifications') IS NOT NULL,
		       to_regclass('notification_push_dispatches') IS NOT NULL,
		       to_regclass('media_cleanup_jobs') IS NOT NULL,
		       to_regclass('webhook_deliveries') IS NOT NULL,
		       to_regclass('reports') IS NOT NULL,
		       to_regclass('fraud_signals') IS NOT NULL,
		       EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('reports_status_created_at_idx') AND indisvalid),
		       to_regclass('fraud_monitor_scan_runs') IS NOT NULL,
		       to_regclass('fraud_monitor_check_snapshots') IS NOT NULL
	`).Scan(&viewBatchLedger, &schedulerLedger, &rollupTable, &rollupDays, &searchView, &searchState,
		&productsTable, &storesTable, &sellerProfilesTable, &usersTable, &adsTable, &analyticsEventsTable, &stockMovementsTable, &salesEventsTable, &notificationsTable, &pushDispatchesTable, &mediaCleanupTable, &webhookDeliveriesTable, &reportsTable, &fraudSignalsTable, &fraudReportIndex, &fraudHistoryRuns, &fraudHistoryChecks)
	if err != nil {
		return result
	}

	result.database = "ok"
	result.inventoryMonitoring = readyOrMissing(productsTable && storesTable && sellerProfilesTable && usersTable && stockMovementsTable && salesEventsTable && notificationsTable && pushDispatchesTable)
	result.viewBatchLedger = readyOrMissing(viewBatchLedger)
	result.schedulerLedger = readyOrMissing(schedulerLedger)
	result.fraudMonitoring = readyOrMissing(reportsTable && fraudSignalsTable && usersTable && adsTable && analyticsEventsTable && fraudReportIndex && fraudHistoryRuns && fraudHistoryChecks)
	result.mediaCleanupQueue = readyOrMissing(mediaCleanupTable)
	result.webhookDeliveryQueue = readyOrMissing(webhookDeliveriesTable)
	result.analyticsRollups = readyOrMissing(rollupTable && rollupDays)
	if !searchView || !searchState {
		result.searchSuggestionIndex = "missing"
	} else {
		var fresh bool
		statusErr := s.db.QueryRowContext(ctx, `
			SELECT "refreshedAt" IS NOT NULL
			  AND "refreshedAt" >= NOW() - INTERVAL '30 minutes'
			  AND "refreshedAt" <= NOW()
			FROM "search_suggestion_index_state" WHERE "singletonId" = 1
		`).Scan(&fresh)
		switch {
		case statusErr != nil:
			result.searchSuggestionIndex = "unknown"
		case fresh:
			result.searchSuggestionIndex = "fresh"
		default:
			result.searchSuggestionIndex = "stale"
		}
	}

	var recommendationView, recommendationState bool
	if err := s.db.QueryRowContext(ctx, `
		SELECT to_regclass('recommendation_item_affinity_mv') IS NOT NULL,
		       to_regclass('recommendation_affinity_index_state') IS NOT NULL
	`).Scan(&recommendationView, &recommendationState); err != nil {
		result.recommendationAffinityIndex = "unknown"
	} else if !recommendationView || !recommendationState {
		result.recommendationAffinityIndex = "missing"
	} else {
		var fresh bool
		statusErr := s.db.QueryRowContext(ctx, `
			SELECT "refreshedAt" IS NOT NULL
			  AND "refreshedAt" >= NOW() - INTERVAL '30 minutes'
			  AND "refreshedAt" <= NOW()
			FROM "recommendation_affinity_index_state" WHERE "singletonId" = 1
		`).Scan(&fresh)
		switch {
		case statusErr != nil:
			result.recommendationAffinityIndex = "unknown"
		case fresh:
			result.recommendationAffinityIndex = "fresh"
		default:
			result.recommendationAffinityIndex = "stale"
		}
	}
	return result
}

// internalDiagnostics is protected by the worker token and reports dependency
// readiness without exposing connection strings, Redis hosts, tokens, or keys.
// The public /healthz endpoint intentionally remains DB-focused so an optional
// Redis outage does not cause Render to restart a worker that can still serve
// database-only maintenance jobs and Express fallbacks.
func (s *server) internalDiagnostics(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	// Probe independent dependencies concurrently. Each probe gets its own
	// deadline, so sequential 1.5s probes cannot exhaust a shared 2s request
	// budget and misreport a reachable Redis as unhealthy.
	var (
		dbStatus     databaseReadiness
		redisStatus  string
		cacheStatus  = "same_as_primary"
		probes       sync.WaitGroup
		cacheDiffers = !sameRedisConfig(s.redisConfig, s.cacheRedisConfig)
	)
	probes.Add(2)
	go func() {
		defer probes.Done()
		dbStatus = s.probeDatabaseReadiness(r.Context())
	}()
	go func() {
		defer probes.Done()
		redisStatus = probeRedis(r.Context(), s.redisConfig)
	}()
	if cacheDiffers {
		probes.Add(1)
		go func() {
			defer probes.Done()
			cacheStatus = probeRedis(r.Context(), s.cacheRedisConfig)
		}()
	}
	probes.Wait()

	cacheRedisStatus := cacheStatus
	if cacheRedisStatus == "same_as_primary" {
		cacheRedisStatus = redisStatus
	}
	fcmStatus := "missing"
	if s.fcmPush != nil {
		fcmStatus = s.fcmPush.ConfigurationStatus()
	}

	status := "ok"
	if dbStatus.database != "ok" || dbStatus.viewBatchLedger != "ready" || dbStatus.schedulerLedger != "ready" ||
		dbStatus.analyticsRollups != "ready" || dbStatus.inventoryMonitoring != "ready" ||
		dbStatus.fraudMonitoring != "ready" || dbStatus.mediaCleanupQueue != "ready" ||
		(s.webhookEnabled && dbStatus.webhookDeliveryQueue != "ready") ||
		(s.recommendationIndexEnabled && dbStatus.recommendationAffinityIndex != "fresh") ||
		redisStatus != "ok" || cacheRedisStatus != "ok" {
		status = "degraded"
	}
	poolStats := sql.DBStats{}
	if s.db != nil {
		poolStats = s.db.Stats()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  status,
		"service": serviceName,
		"dependencies": map[string]string{
			"postgres":                    dbStatus.database,
			"redis":                       redisStatus,
			"cacheRedis":                  cacheRedisStatus,
			"viewBatchLedger":             dbStatus.viewBatchLedger,
			"schedulerLedger":             dbStatus.schedulerLedger,
			"analyticsRollups":            dbStatus.analyticsRollups,
			"searchSuggestionIndex":       dbStatus.searchSuggestionIndex,
			"recommendationAffinityIndex": dbStatus.recommendationAffinityIndex,
			"inventoryMonitoring":         dbStatus.inventoryMonitoring,
			"fraudMonitoring":             dbStatus.fraudMonitoring,
			"mediaCleanupQueue":           dbStatus.mediaCleanupQueue,
			"webhookDeliveryQueue":        dbStatus.webhookDeliveryQueue,
			"firebaseCredentials":         fcmStatus,
		},
		"databasePool": map[string]any{
			"openConnections":    poolStats.OpenConnections,
			"inUse":              poolStats.InUse,
			"idle":               poolStats.Idle,
			"maxOpenConnections": poolStats.MaxOpenConnections,
		},
	})
}

func sameRedisConfig(left, right *rediswire.Config) bool {
	if left == nil || right == nil {
		return left == right
	}
	return left.Addr == right.Addr && left.Username == right.Username &&
		left.Password == right.Password && left.TLS == right.TLS && left.DB == right.DB
}

func probeRedis(parent context.Context, config *rediswire.Config) string {
	if config == nil {
		return "not_configured"
	}
	ctx, cancel := context.WithTimeout(parent, dependencyProbeTime)
	defer cancel()
	conn, err := rediswire.Dial(ctx, config)
	if err != nil {
		return "unhealthy"
	}
	defer conn.Close()
	response, err := conn.Do(ctx, "PING")
	if err != nil || response != "PONG" {
		return "unhealthy"
	}
	return "ok"
}
