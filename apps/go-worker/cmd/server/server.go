package main

import (
	"database/sql"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"marketplat/apps/go-worker/internal/emailoutbox"
	"marketplat/apps/go-worker/internal/fcmpush"
	"marketplat/apps/go-worker/internal/loadtracker"
	"marketplat/apps/go-worker/internal/rediswire"
	"marketplat/apps/go-worker/internal/storycleanup"
	"marketplat/apps/go-worker/internal/webpush"
)

type server struct {
	db                                 *sql.DB
	load                               *loadtracker.Tracker
	redisConfig                        *rediswire.Config
	redisPool                          *rediswire.Pool
	cacheRedisConfig                   *rediswire.Config
	cacheRedisPool                     *rediswire.Pool
	presenceRedisPool                  *rediswire.Pool
	token                              string
	apiBaseURL                         string
	outboxEnabled                      bool
	outboxEdgePurgeURL                 string
	outboxEdgePurgeToken               string
	outboxWorkerActive                 atomic.Bool
	emailOutboxWorkerActive            atomic.Bool
	pushDispatchEnabled                bool
	emailOutboxEnabled                 bool
	notificationQueueEnabled           bool
	notificationQueueWorkerActive      atomic.Bool
	nativeEmailFallbackEnabled         bool
	failedTaskReplayEnabled            bool
	adminStatsSnapshotEnabled          bool
	nativeEmailFallbackActive          atomic.Bool
	nativeEmailFallbackExpressFallback atomic.Bool
	frontendURL                        string
	emailFallbackGapMinutes            int
	emailOutboxConfig                  emailoutbox.Config
	searchIndexEnabled                 bool
	recommendationIndexEnabled         bool
	webhookEnabled                     bool
	internalFlushEnabled               bool
	internalFlushInterval              time.Duration
	internalSchedulerEnabled           bool
	internalSchedulerInterval          time.Duration
	webhookURL                         string
	webhookSecret                      string
	webhookWorkerActive                atomic.Bool
	pushDispatchActive                 atomic.Bool
	retentionDays                      int
	failedTaskRetentionDays            int
	conversationRetentionDays          int
	marketplaceOrderPendingTTLHours    int
	batchSize                          int
	logger                             *slog.Logger
	cloudinary                         *storycleanup.Client
	fcmPush                            *fcmpush.Client
	webPush                            *webpush.Client
	outboxCoverage                     outboxCoverageCache
	jobGates                           sync.Map // map[int64]*sync.Mutex; process-local fast gate before the DB advisory lock.
}

func newServer(cfg config, db *sql.DB, logger *slog.Logger) *server {
	primaryRedisPool := rediswire.NewPool(cfg.Redis, 2)
	cacheRedisPool := primaryRedisPool
	presenceRedisPool := rediswire.NewPool(cfg.PresenceRedis, 1)
	if !sameRedisConfig(cfg.Redis, cfg.CacheRedis) {
		// Cache-generation bumps are serial in the Outbox worker. A dedicated
		// cache endpoint therefore needs only one connection; when both roles
		// use the same Redis service, reuse the primary pool instead of opening
		// a second pair of TLS/AUTH connections to the same instance.
		cacheRedisPool = rediswire.NewPool(cfg.CacheRedis, 1)
	}
	return &server{
		db:                              db,
		load:                            loadtracker.New(),
		redisConfig:                     cfg.Redis,
		redisPool:                       primaryRedisPool,
		cacheRedisConfig:                cfg.CacheRedis,
		cacheRedisPool:                  cacheRedisPool,
		presenceRedisPool:               presenceRedisPool,
		token:                           cfg.Token,
		apiBaseURL:                      cfg.APIBaseURL,
		outboxEnabled:                   cfg.OutboxEnabled,
		outboxEdgePurgeURL:              cfg.OutboxEdgePurgeURL,
		outboxEdgePurgeToken:            cfg.OutboxEdgePurgeToken,
		pushDispatchEnabled:             cfg.PushDispatchEnabled,
		emailOutboxEnabled:              cfg.EmailOutboxEnabled,
		notificationQueueEnabled:        cfg.NotificationQueueEnabled,
		nativeEmailFallbackEnabled:      cfg.NativeEmailFallbackEnabled,
		failedTaskReplayEnabled:         cfg.FailedTaskReplayEnabled,
		adminStatsSnapshotEnabled:       cfg.AdminStatsSnapshotEnabled,
		frontendURL:                     cfg.FrontendURL,
		emailFallbackGapMinutes:         cfg.EmailFallbackGapMinutes,
		emailOutboxConfig:               cfg.EmailOutbox,
		searchIndexEnabled:              cfg.SearchIndexEnabled,
		recommendationIndexEnabled:      cfg.RecommendationIndexEnabled,
		webhookEnabled:                  cfg.WebhookEnabled,
		internalFlushEnabled:            cfg.InternalFlushEnabled,
		internalSchedulerEnabled:        cfg.InternalSchedulerEnabled,
		internalSchedulerInterval:       cfg.InternalSchedulerInterval,
		internalFlushInterval:           cfg.InternalFlushInterval,
		webhookURL:                      cfg.WebhookURL,
		webhookSecret:                   cfg.WebhookSecret,
		retentionDays:                   cfg.RetentionDays,
		failedTaskRetentionDays:         cfg.FailedTaskRetentionDays,
		conversationRetentionDays:       cfg.ConversationRetentionDays,
		marketplaceOrderPendingTTLHours: cfg.MarketplaceOrderPendingTTLHours,
		batchSize:                       cfg.BatchSize,
		logger:                          logger,
		cloudinary: storycleanup.NewClient(
			os.Getenv("CLOUDINARY_CLOUD_NAME"),
			os.Getenv("CLOUDINARY_API_KEY"),
			os.Getenv("CLOUDINARY_API_SECRET"),
		),
		fcmPush: fcmpush.NewFromEnv(),
		webPush: cfg.WebPush,
	}
}

// handler is the full production handler chain: security headers, selective
// request logging, load tracking, then the route table.
func (s *server) handler() http.Handler {
	return securityHeaders(requestLogging(s.logger, s.load.Middleware(s.routes())))
}

func (s *server) newHTTPServer(addr string) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           s.handler(),
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       5 * time.Second,
		WriteTimeout:      10 * time.Minute,
		IdleTimeout:       45 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
}

// routes is the single source of truth for the worker's HTTP surface; tests
// build their handler from it so the route table cannot drift.
func (s *server) routes() *http.ServeMux {
	mux := http.NewServeMux()

	// Health and diagnostics.
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /readyz", s.readyz)
	mux.HandleFunc("GET /metrics", s.prometheusMetrics)
	mux.HandleFunc("GET /internal/diagnostics", s.internalDiagnostics)

	// Monitors and integrity scans.
	mux.HandleFunc("POST /internal/integrity/scan", s.runDataIntegrityScan)
	mux.HandleFunc("POST /internal/fraud/monitor/scan", s.runFraudMonitorScan)
	mux.HandleFunc("POST /internal/inventory/store-summary", s.getInventoryStoreSummary)
	mux.HandleFunc("POST /internal/jobs/inventory-monitor", s.runInventoryMonitor)

	// Analytics.
	mux.HandleFunc("POST /internal/analytics/events", s.ingestAnalyticsEvents)
	mux.HandleFunc("POST /internal/jobs/analytics-buffer-flush", s.runAnalyticsBufferFlush)
	mux.HandleFunc("POST /internal/analytics/summary", s.getAnalyticsSummary)
	mux.HandleFunc("POST /internal/jobs/analytics-rollup", s.runAnalyticsRollup)
	mux.HandleFunc("POST /internal/jobs/analytics-retention", s.runAnalyticsRetention)

	// Search index.
	mux.HandleFunc("POST /internal/jobs/search-index-refresh", s.runSearchIndexRefresh)
	mux.HandleFunc("GET /internal/search/index-status", s.searchIndexStatus)

	// Recommendation affinity projection.
	mux.HandleFunc("POST /internal/jobs/recommendation-index-refresh", s.runRecommendationIndexRefresh)
	mux.HandleFunc("GET /internal/recommendations/index-status", s.recommendationIndexStatus)
	// Item 12: AD rail aggregation (shadow first, then Go-first cutover).
	mux.HandleFunc("POST /internal/recommendations/aggregate", s.aggregateRecommendations)
	// Item 13: home-feed rails (shadow first, same cutover posture as item 12).
	mux.HandleFunc("POST /internal/home/feed-rails", s.homeFeedRails)
	// Item 14: unified search (shadow first, same cutover posture).
	mux.HandleFunc("POST /internal/search/query", s.searchQuery)

	// Retention and digests.
	mux.HandleFunc("POST /internal/jobs/auth-token-retention", s.runAuthTokenRetention)
	mux.HandleFunc("POST /internal/jobs/notification-retention", s.runNotificationRetention)
	mux.HandleFunc("POST /internal/jobs/failed-task-retention", s.runFailedTaskRetention)
	mux.HandleFunc("POST /internal/jobs/notification-digest", s.runNotificationDigest)

	// Exports and reports.
	mux.HandleFunc("GET /internal/exports/products.csv", s.exportProductsCSV)
	mux.HandleFunc("GET /internal/exports/users.csv", s.exportUsersCSV)
	mux.HandleFunc("POST /internal/exports/user.json", s.exportUserJSON)
	mux.HandleFunc("GET /internal/exports/reports.csv", s.exportReportsCSV)
	mux.HandleFunc("POST /internal/exports/sales.csv", s.exportSalesCSV)
	mux.HandleFunc("POST /internal/reports/sales-insights", s.getSalesInsights)

	// Scheduled maintenance jobs.
	mux.HandleFunc("POST /internal/jobs/weekly-ad-views", s.runWeeklyAdViews)
	mux.HandleFunc("POST /internal/jobs/weekly-store-views", s.runWeeklyStoreViews)
	mux.HandleFunc("POST /internal/jobs/weekly-service-views", s.runWeeklyServiceViews)
	mux.HandleFunc("POST /internal/jobs/seller-response-metrics", s.runSellerResponseMetrics)
	mux.HandleFunc("POST /internal/jobs/sales-daily-reminder", s.runSalesDailyReminder)
	mux.HandleFunc("POST /internal/jobs/sales-debt-reminder", s.runSalesDebtReminder)
	mux.HandleFunc("POST /internal/jobs/sales-overdue-installments", s.runSalesOverdueInstallments)
	mux.HandleFunc("POST /internal/jobs/weekly-sales-report", s.runWeeklySalesReport)
	mux.HandleFunc("POST /internal/jobs/activity-buffer-flush", s.runActivityBufferFlush)
	mux.HandleFunc("POST /internal/jobs/views-buffer-flush", s.runViewsBufferFlush)
	mux.HandleFunc("POST /internal/jobs/expire-open-requests", s.runExpireOpenRequests)
	mux.HandleFunc("POST /internal/jobs/demote-stale-boosts", s.runDemoteStaleBoosts)
	mux.HandleFunc("POST /internal/jobs/expire-service-requests", s.runExpireServiceRequests)
	mux.HandleFunc("POST /internal/jobs/expire-ads", s.runExpireAds)
	mux.HandleFunc("POST /internal/jobs/promotion-lifecycle", s.runPromotionLifecycle)

	// Imports.
	mux.HandleFunc("POST /internal/imports/products/inventory/parse", s.parseProductInventoryCSV)

	// Media.
	mux.HandleFunc("POST /internal/jobs/cleanup-expired-stories", s.runCleanupExpiredStories)
	mux.HandleFunc("POST /internal/jobs/cleanup-media-assets", s.runCleanupMediaAssets)
	mux.HandleFunc("GET /internal/media/cleanup/status", s.mediaCleanupStatus)

	// Outbox, scheduler and push.
	mux.HandleFunc("POST /internal/outbox/execute-event", s.executeOutboxEvent)
	mux.HandleFunc("GET /internal/outbox/worker-status", s.outboxWorkerStatus)
	mux.HandleFunc("POST /internal/scheduler/run-due", s.runDueScheduledJobs)
	mux.HandleFunc("POST /internal/scheduler/run-sales-notifications", s.runDueSalesNotifications)
	mux.HandleFunc("POST /internal/push/fcm/send", s.sendFcmPush)
	mux.HandleFunc("GET /internal/push/dispatch/worker-status", s.pushDispatchWorkerStatus)
	mux.HandleFunc("GET /internal/webhooks/delivery/status", s.webhookDeliveryStatus)

	return mux
}
