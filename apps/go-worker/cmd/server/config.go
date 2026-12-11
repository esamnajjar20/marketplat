package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"marketplat/apps/go-worker/internal/analyticsretention"
	"marketplat/apps/go-worker/internal/emailoutbox"
	"marketplat/apps/go-worker/internal/failedtaskretention"
	"marketplat/apps/go-worker/internal/rediswire"
	"marketplat/apps/go-worker/internal/webhookdelivery"
	"marketplat/apps/go-worker/internal/webpush"
)

const (
	defaultListenAddr                = ":8081"
	defaultRetentionDays             = 90
	maxRetentionDays                 = 3650
	maxRetentionBatchSize            = 50000
	defaultMaxOpenConns              = 2
	defaultInternalFlushSeconds      = 60
	defaultInternalSchedulerSeconds  = 300
	defaultConversationRetentionDays = 365
	maxAllowedOpenConns              = 16
	minConnsForOutbox                = 2
	minConnsForOutboxAndPush         = 4
	minConnsForWebhook               = 2
	minConnsForOutboxWebhook         = 3
	minConnsForPushWebhook           = 3
	minConnsForAllWorkers            = 5
	minConnsForEmailPlusWorker       = 3
	minConnsForEmailPlusPair         = 4
	minConnsForEmailOutboxPush       = 5
	minConnsForEmailAllWorkers       = 6
)

// config is the validated, immutable process configuration. Parsing lives in
// loadConfig so that every environment rule can be unit-tested without
// starting the server or touching the database.
type config struct {
	DatabaseURL                       string
	Token                             string
	Addr                              string
	APIBaseURL                        string
	OutboxEnabled                     bool
	OutboxEdgePurgeURL                string
	OutboxEdgePurgeToken              string
	PushDispatchEnabled               bool
	EmailOutboxEnabled                bool
	EmailOutboxDisabledReason         string
	NotificationQueueEnabled          bool
	NativeEmailFallbackEnabled        bool
	NativeEmailFallbackDisabledReason string
	FailedTaskReplayEnabled           bool
	AdminStatsSnapshotEnabled         bool
	FrontendURL                       string
	EmailFallbackGapMinutes           int
	EmailOutbox                       emailoutbox.Config
	SearchIndexEnabled                bool
	RecommendationIndexEnabled        bool
	WebhookEnabled                    bool
	InternalFlushEnabled              bool
	InternalFlushInterval             time.Duration
	InternalSchedulerEnabled          bool
	InternalSchedulerInterval         time.Duration
	WebhookURL                        string
	WebhookSecret                     string
	RetentionDays                     int
	FailedTaskRetentionDays           int
	ConversationRetentionDays         int
	MarketplaceOrderPendingTTLHours   int
	BatchSize                         int
	MaxOpenConns                      int
	Redis                             *rediswire.Config
	PresenceRedis                     *rediswire.Config
	CacheRedis                        *rediswire.Config
	WebPush                           *webpush.Client
}

func loadConfig() (config, error) {
	var cfg config
	var err error

	databaseURL := firstNonEmptyEnv("GO_WORKER_DATABASE_URL", "DIRECT_URL", "DATABASE_URL")
	if databaseURL != "" {
		if databaseURL, err = normalizeDatabaseURL(databaseURL); err != nil {
			return cfg, fmt.Errorf("invalid DATABASE_URL: %w", err)
		}
	}
	cfg.DatabaseURL = databaseURL
	cfg.Token = strings.TrimSpace(os.Getenv("GO_WORKER_TOKEN"))

	if cfg.OutboxEnabled, err = envBool("GO_WORKER_OUTBOX_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_OUTBOX_ENABLED: %w", err)
	}
	// Same variable names as the Express API services so the purge transport can
	// be mirrored onto this service without renaming anything. Only when both
	// are set does the Go outbox worker claim EDGE_CACHE_PURGE events; without
	// them those events stay claimable by the Express fallback worker.
	cfg.OutboxEdgePurgeURL = strings.TrimSpace(os.Getenv("EDGE_WORKER_PURGE_URL"))
	cfg.OutboxEdgePurgeToken = strings.TrimSpace(os.Getenv("EDGE_WORKER_PURGE_TOKEN"))
	if cfg.PushDispatchEnabled, err = envBool("GO_WORKER_PUSH_DISPATCH_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_PUSH_DISPATCH_ENABLED: %w", err)
	}
	if cfg.EmailOutboxEnabled, err = envBool("GO_WORKER_EMAIL_OUTBOX_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_EMAIL_OUTBOX_ENABLED: %w", err)
	}
	if cfg.NotificationQueueEnabled, err = envBool("GO_WORKER_NOTIFICATION_QUEUE_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_NOTIFICATION_QUEUE_ENABLED: %w", err)
	}
	if cfg.NativeEmailFallbackEnabled, err = envBool("GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED: %w", err)
	}
	if cfg.FailedTaskReplayEnabled, err = envBool("GO_WORKER_FAILED_TASK_REPLAY_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_FAILED_TASK_REPLAY_ENABLED: %w", err)
	}
	if cfg.AdminStatsSnapshotEnabled, err = envBool("GO_WORKER_ADMIN_STATS_SNAPSHOT_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_ADMIN_STATS_SNAPSHOT_ENABLED: %w", err)
	}
	cfg.FrontendURL = strings.TrimRight(strings.TrimSpace(os.Getenv("FRONTEND_URL")), "/")
	if cfg.EmailFallbackGapMinutes, err = envIntInRange("NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES", 60, 1, 10080); err != nil {
		return cfg, err
	}
	smtpSecure, err := envBool("SMTP_SECURE", false)
	if err != nil {
		return cfg, fmt.Errorf("invalid SMTP_SECURE: %w", err)
	}
	cfg.EmailOutbox = emailoutbox.Config{
		EncryptionKey:      strings.TrimSpace(os.Getenv("EMAIL_OUTBOX_ENCRYPTION_KEY")),
		ResendAPIKey:       strings.TrimSpace(os.Getenv("RESEND_API_KEY")),
		GmailUser:          strings.TrimSpace(os.Getenv("GMAIL_USER")),
		GoogleClientID:     strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID")),
		GoogleClientSecret: strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_SECRET")),
		GoogleRefreshToken: strings.TrimSpace(os.Getenv("GOOGLE_REFRESH_TOKEN")),
		SMTPHost:           strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:           strings.TrimSpace(os.Getenv("SMTP_PORT")),
		SMTPUser:           strings.TrimSpace(os.Getenv("SMTP_USER")),
		SMTPPassword:       strings.TrimSpace(os.Getenv("SMTP_PASSWORD")),
		SMTPFromEmail:      strings.TrimSpace(os.Getenv("SMTP_FROM_EMAIL")),
		SMTPFromName:       strings.TrimSpace(os.Getenv("SMTP_FROM_NAME")),
		SMTPRequireTLS:     smtpSecure,
	}
	if cfg.EmailOutboxEnabled && cfg.EmailOutbox.EncryptionKey == "" {
		return cfg, errors.New("GO_WORKER_EMAIL_OUTBOX_ENABLED requires EMAIL_OUTBOX_ENCRYPTION_KEY")
	}
	if cfg.EmailOutboxEnabled && !cfg.EmailOutbox.ProviderConfigured() {
		cfg.EmailOutboxEnabled = false
		cfg.EmailOutboxDisabledReason = "no complete Gmail OAuth, Resend, or SMTP provider is configured; email delivery remains disabled"
	}
	if cfg.SearchIndexEnabled, err = envBool("GO_WORKER_SEARCH_INDEX_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_SEARCH_INDEX_ENABLED: %w", err)
	}
	if cfg.RecommendationIndexEnabled, err = envBool("GO_WORKER_RECOMMENDATION_INDEX_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_RECOMMENDATION_INDEX_ENABLED: %w", err)
	}
	if cfg.InternalFlushEnabled, err = envBool("GO_WORKER_INTERNAL_FLUSH_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_INTERNAL_FLUSH_ENABLED: %w", err)
	}
	flushSeconds, err := envIntInRange("GO_WORKER_INTERNAL_FLUSH_INTERVAL_SECONDS", defaultInternalFlushSeconds, 10, 3600)
	if err != nil {
		return cfg, err
	}
	cfg.InternalFlushInterval = time.Duration(flushSeconds) * time.Second
	if cfg.InternalSchedulerEnabled, err = envBool("GO_WORKER_INTERNAL_SCHEDULER_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_INTERNAL_SCHEDULER_ENABLED: %w", err)
	}
	schedulerSeconds, err := envIntInRange("GO_WORKER_INTERNAL_SCHEDULER_INTERVAL_SECONDS", defaultInternalSchedulerSeconds, 60, 3600)
	if err != nil {
		return cfg, err
	}
	cfg.InternalSchedulerInterval = time.Duration(schedulerSeconds) * time.Second
	vapidPublic := strings.TrimSpace(os.Getenv("VAPID_PUBLIC_KEY"))
	vapidPrivate := strings.TrimSpace(os.Getenv("VAPID_PRIVATE_KEY"))
	vapidSubject := strings.TrimSpace(os.Getenv("VAPID_SUBJECT"))
	if vapidPublic != "" || vapidPrivate != "" {
		if vapidPublic == "" || vapidPrivate == "" || vapidSubject == "" {
			return cfg, errors.New("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must be configured together")
		}
		cfg.WebPush, err = webpush.New(webpush.Config{PublicKey: vapidPublic, PrivateKey: vapidPrivate, Subject: vapidSubject})
		if err != nil {
			return cfg, fmt.Errorf("invalid native Go Web Push configuration: %w", err)
		}
	}
	cfg.WebhookURL = strings.TrimSpace(os.Getenv("GO_WORKER_WEBHOOK_URL"))
	cfg.WebhookSecret = strings.TrimSpace(os.Getenv("GO_WORKER_WEBHOOK_SECRET"))
	if err := webhookdelivery.ValidateConfig(webhookdelivery.Config{URL: cfg.WebhookURL, Secret: cfg.WebhookSecret}); err != nil {
		return cfg, fmt.Errorf("invalid webhook delivery configuration: %w", err)
	}
	cfg.WebhookEnabled = cfg.WebhookURL != "" && cfg.WebhookSecret != ""
	if cfg.DatabaseURL == "" || cfg.Token == "" {
		return cfg, errors.New("GO_WORKER_DATABASE_URL, DIRECT_URL, or DATABASE_URL and GO_WORKER_TOKEN are required")
	}

	if cfg.RetentionDays, err = envIntInRange("ANALYTICS_RETENTION_DAYS", defaultRetentionDays, 1, maxRetentionDays); err != nil {
		return cfg, err
	}
	if cfg.FailedTaskRetentionDays, err = envIntInRange(
		"FAILED_TASK_RETENTION_DAYS",
		failedtaskretention.DefaultRetentionDays,
		1,
		failedtaskretention.MaxRetentionDays,
	); err != nil {
		return cfg, err
	}
	if cfg.BatchSize, err = envIntInRange("ANALYTICS_RETENTION_BATCH_SIZE", analyticsretention.DefaultBatchSize, 1, maxRetentionBatchSize); err != nil {
		return cfg, err
	}
	if cfg.ConversationRetentionDays, err = envIntInRange("CONVERSATION_RETENTION_DAYS", defaultConversationRetentionDays, 30, 3650); err != nil {
		return cfg, err
	}
	if cfg.MarketplaceOrderPendingTTLHours, err = envIntInRange("MARKETPLACE_ORDER_PENDING_TTL_HOURS", 0, 0, 720); err != nil {
		return cfg, err
	}
	if cfg.MaxOpenConns, err = envIntInRange("DB_MAX_OPEN_CONNS", defaultMaxOpenConns, 1, maxAllowedOpenConns); err != nil {
		return cfg, err
	}
	indexingEnabled := cfg.SearchIndexEnabled || cfg.RecommendationIndexEnabled
	if indexingEnabled {
		// Index refreshes hold one dedicated connection for a materialized-view
		// rebuild. Keep another connection free for internal requests and worker
		// heartbeats so the helper does not starve Express-facing operations.
		minimum := 2
		switch {
		case cfg.OutboxEnabled && cfg.PushDispatchEnabled && cfg.WebhookEnabled:
			minimum = 6 // three workers need 5, plus one spare for the index refresh.
		case cfg.OutboxEnabled && cfg.PushDispatchEnabled:
			minimum = 5 // outbox + push need 4, plus one spare.
		case cfg.OutboxEnabled && cfg.WebhookEnabled, cfg.PushDispatchEnabled && cfg.WebhookEnabled:
			minimum = 4 // each pair needs 3, plus one spare.
		case cfg.OutboxEnabled || cfg.PushDispatchEnabled || cfg.WebhookEnabled:
			minimum = 3 // one independent worker plus one index connection and one spare.
		}
		if cfg.EmailOutboxEnabled {
			minimum++ // one independent claim/delivery loop shares the DB pool.
		}
		if cfg.MaxOpenConns < minimum {
			return cfg, fmt.Errorf("enabled Go workers and indexes require DB_MAX_OPEN_CONNS of at least %d", minimum)
		}
	}

	if cfg.NotificationQueueEnabled {
		// notificationqueue can persist up to three target outcomes concurrently
		// while its parent/target lease heartbeat needs another connection.
		// Keep this minimum aligned with targetConcurrency=3 in the worker.
		required := 4
		if cfg.OutboxEnabled && cfg.PushDispatchEnabled {
			required = 5
		}
		if cfg.EmailOutboxEnabled && (cfg.OutboxEnabled || cfg.PushDispatchEnabled) {
			required++
		}
		if cfg.WebhookEnabled {
			required++
		}
		if cfg.SearchIndexEnabled || cfg.RecommendationIndexEnabled {
			required++
		}
		if cfg.MaxOpenConns < required {
			return cfg, fmt.Errorf("GO_WORKER_NOTIFICATION_QUEUE_ENABLED requires DB_MAX_OPEN_CONNS of at least %d with the selected workers", required)
		}
	}

	if cfg.OutboxEnabled && cfg.MaxOpenConns < minConnsForOutbox {
		return cfg, errors.New("GO_WORKER_OUTBOX_ENABLED requires DB_MAX_OPEN_CONNS of at least 2 so lease heartbeats can run beside the event transaction")
	}
	if cfg.OutboxEnabled && cfg.PushDispatchEnabled && cfg.MaxOpenConns < minConnsForOutboxAndPush {
		return cfg, errors.New("enabling both Go Outbox and Push Dispatch requires DB_MAX_OPEN_CONNS of at least 4 to avoid starving independent lease heartbeats")
	}
	if cfg.WebhookEnabled && cfg.MaxOpenConns < minConnsForWebhook {
		return cfg, errors.New("GO_WORKER_WEBHOOK_URL requires DB_MAX_OPEN_CONNS of at least 2")
	}
	if cfg.OutboxEnabled && cfg.WebhookEnabled && !cfg.PushDispatchEnabled && cfg.MaxOpenConns < minConnsForOutboxWebhook {
		return cfg, errors.New("Go Outbox plus webhook delivery requires DB_MAX_OPEN_CONNS of at least 3")
	}
	if cfg.PushDispatchEnabled && cfg.WebhookEnabled && !cfg.OutboxEnabled && cfg.MaxOpenConns < minConnsForPushWebhook {
		return cfg, errors.New("Go Push Dispatch plus webhook delivery requires DB_MAX_OPEN_CONNS of at least 3")
	}
	if cfg.OutboxEnabled && cfg.PushDispatchEnabled && cfg.WebhookEnabled && cfg.MaxOpenConns < minConnsForAllWorkers {
		return cfg, errors.New("enabling Go Outbox, Push Dispatch and webhook delivery requires DB_MAX_OPEN_CONNS of at least 5")
	}
	if cfg.EmailOutboxEnabled {
		switch {
		case cfg.OutboxEnabled && cfg.PushDispatchEnabled && cfg.WebhookEnabled && cfg.MaxOpenConns < minConnsForEmailAllWorkers:
			return cfg, errors.New("enabling Email Outbox with Go Outbox, Push Dispatch and webhook delivery requires DB_MAX_OPEN_CONNS of at least 6")
		case cfg.OutboxEnabled && cfg.PushDispatchEnabled && cfg.MaxOpenConns < minConnsForEmailOutboxPush:
			return cfg, errors.New("enabling Email Outbox with Go Outbox and Push Dispatch requires DB_MAX_OPEN_CONNS of at least 5")
		case (cfg.OutboxEnabled && cfg.WebhookEnabled || cfg.PushDispatchEnabled && cfg.WebhookEnabled) && cfg.MaxOpenConns < minConnsForEmailPlusPair:
			return cfg, errors.New("enabling Email Outbox with webhook and another durable worker requires DB_MAX_OPEN_CONNS of at least 4")
		case (cfg.OutboxEnabled || cfg.PushDispatchEnabled || cfg.WebhookEnabled) && cfg.MaxOpenConns < minConnsForEmailPlusWorker:
			return cfg, errors.New("enabling Email Outbox with another durable worker requires DB_MAX_OPEN_CONNS of at least 3")
		}
	}

	if cfg.Redis, err = rediswire.ConfigFromEnv(); err != nil {
		return cfg, fmt.Errorf("invalid Redis configuration: %w", err)
	}
	if cfg.CacheRedis, err = rediswire.CacheConfigFromEnv(cfg.Redis); err != nil {
		return cfg, fmt.Errorf("invalid cache Redis configuration: %w", err)
	}
	if cfg.NativeEmailFallbackEnabled {
		switch {
		case !cfg.NotificationQueueEnabled || !cfg.EmailOutboxEnabled:
			cfg.NativeEmailFallbackEnabled = false
			cfg.NativeEmailFallbackDisabledReason = "native email fallback requires both notification queue and email outbox workers"
		default:
			cfg.PresenceRedis, err = rediswire.PresenceConfigFromEnv()
			if err != nil {
				cfg.NativeEmailFallbackDisabledReason = "presence Redis configuration is invalid: " + err.Error()
			} else if cfg.PresenceRedis == nil {
				cfg.NativeEmailFallbackDisabledReason = "REDIS_PRESENCE_URL is not configured"
			}
			parsedFrontendURL, parseErr := url.ParseRequestURI(cfg.FrontendURL)
			if cfg.NativeEmailFallbackDisabledReason == "" && (parseErr != nil || (parsedFrontendURL.Scheme != "http" && parsedFrontendURL.Scheme != "https") || parsedFrontendURL.Hostname() == "" || parsedFrontendURL.User != nil || parsedFrontendURL.RawQuery != "" || parsedFrontendURL.Fragment != "") {
				cfg.NativeEmailFallbackDisabledReason = "FRONTEND_URL must be an absolute http(s) URL without credentials, query, or fragment"
			}
			if cfg.NativeEmailFallbackDisabledReason != "" {
				cfg.NativeEmailFallbackEnabled = false
				cfg.PresenceRedis = nil
			}
		}
	}

	if cfg.InternalFlushEnabled && cfg.Redis == nil {
		return cfg, errors.New("GO_WORKER_INTERNAL_FLUSH_ENABLED requires a configured buffer Redis connection")
	}

	cfg.APIBaseURL = strings.TrimSpace(os.Getenv("GO_WORKER_API_URL"))
	if cfg.OutboxEnabled && cfg.CacheRedis == nil {
		return cfg, errors.New("GO_WORKER_OUTBOX_ENABLED requires a configured cache Redis connection")
	}
	if cfg.OutboxEnabled || cfg.PushDispatchEnabled || cfg.NotificationQueueEnabled || cfg.FailedTaskReplayEnabled {
		if cfg.APIBaseURL, err = normalizeAPIBaseURL(cfg.APIBaseURL); err != nil {
			return cfg, fmt.Errorf("enabled Go Outbox/Push/Notification queue requires a valid GO_WORKER_API_URL: %w", err)
		}
	}
	if cfg.InternalSchedulerEnabled {
		if cfg.APIBaseURL, err = normalizeAPIBaseURL(cfg.APIBaseURL); err != nil {
			return cfg, fmt.Errorf("GO_WORKER_INTERNAL_SCHEDULER_ENABLED requires a valid GO_WORKER_API_URL: %w", err)
		}
	}

	cfg.Addr = strings.TrimSpace(os.Getenv("GO_WORKER_ADDR"))
	if cfg.Addr == "" {
		cfg.Addr = defaultListenAddr
	}
	return cfg, nil
}

// envIntInRange reads an integer environment variable and enforces lo <= n <= hi.
func envIntInRange(name string, fallback, lo, hi int) (int, error) {
	value, err := envInt(name, fallback)
	if err != nil {
		return 0, fmt.Errorf("invalid %s: %w", name, err)
	}
	if value < lo || value > hi {
		return 0, fmt.Errorf("%s must be between %d and %d", name, lo, hi)
	}
	return value, nil
}

func envBool(name string, fallback bool) (bool, error) {
	value := strings.TrimSpace(os.Getenv(name))
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, err
	}
	return parsed, nil
}

func firstNonEmptyEnv(names ...string) string {
	for _, name := range names {
		if value := strings.TrimSpace(os.Getenv(name)); value != "" {
			return value
		}
	}
	return ""
}

func envInt(name string, fallback int) (int, error) {
	value := strings.TrimSpace(os.Getenv(name))
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil {
		return 0, errors.New(name + " must be an integer")
	}
	return n, nil
}
