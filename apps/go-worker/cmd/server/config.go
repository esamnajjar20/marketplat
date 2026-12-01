package main

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"marketplat/apps/go-worker/internal/analyticsretention"
	"marketplat/apps/go-worker/internal/rediswire"
	"marketplat/apps/go-worker/internal/webhookdelivery"
)

const (
	defaultListenAddr           = ":8081"
	defaultRetentionDays        = 90
	maxRetentionDays            = 3650
	maxRetentionBatchSize       = 50000
	defaultMaxOpenConns         = 2
	defaultInternalFlushSeconds = 60
	maxAllowedOpenConns         = 16
	minConnsForOutbox           = 2
	minConnsForOutboxAndPush    = 4
	minConnsForWebhook          = 2
	minConnsForOutboxWebhook    = 3
	minConnsForPushWebhook      = 3
	minConnsForAllWorkers       = 5
)

// config is the validated, immutable process configuration. Parsing lives in
// loadConfig so that every environment rule can be unit-tested without
// starting the server or touching the database.
type config struct {
	DatabaseURL                string
	Token                      string
	Addr                       string
	APIBaseURL                 string
	OutboxEnabled              bool
	PushDispatchEnabled        bool
	SearchIndexEnabled         bool
	RecommendationIndexEnabled bool
	WebhookEnabled             bool
	InternalFlushEnabled       bool
	InternalFlushInterval      time.Duration
	WebhookURL                 string
	WebhookSecret              string
	RetentionDays              int
	BatchSize                  int
	MaxOpenConns               int
	Redis                      *rediswire.Config
	CacheRedis                 *rediswire.Config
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
	if cfg.PushDispatchEnabled, err = envBool("GO_WORKER_PUSH_DISPATCH_ENABLED", false); err != nil {
		return cfg, fmt.Errorf("invalid GO_WORKER_PUSH_DISPATCH_ENABLED: %w", err)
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
	if cfg.BatchSize, err = envIntInRange("ANALYTICS_RETENTION_BATCH_SIZE", analyticsretention.DefaultBatchSize, 1, maxRetentionBatchSize); err != nil {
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
		if cfg.MaxOpenConns < minimum {
			return cfg, fmt.Errorf("GO_WORKER_SEARCH_INDEX_ENABLED or GO_WORKER_RECOMMENDATION_INDEX_ENABLED requires DB_MAX_OPEN_CONNS of at least %d for the enabled worker combination", minimum)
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

	if cfg.Redis, err = rediswire.ConfigFromEnv(); err != nil {
		return cfg, fmt.Errorf("invalid Redis configuration: %w", err)
	}
	if cfg.CacheRedis, err = rediswire.CacheConfigFromEnv(cfg.Redis); err != nil {
		return cfg, fmt.Errorf("invalid cache Redis configuration: %w", err)
	}

	if cfg.InternalFlushEnabled && cfg.Redis == nil {
		return cfg, errors.New("GO_WORKER_INTERNAL_FLUSH_ENABLED requires a configured buffer Redis connection")
	}

	cfg.APIBaseURL = strings.TrimSpace(os.Getenv("GO_WORKER_API_URL"))
	if cfg.OutboxEnabled && cfg.CacheRedis == nil {
		return cfg, errors.New("GO_WORKER_OUTBOX_ENABLED requires a configured cache Redis connection")
	}
	if cfg.OutboxEnabled || cfg.PushDispatchEnabled {
		if cfg.APIBaseURL, err = normalizeAPIBaseURL(cfg.APIBaseURL); err != nil {
			return cfg, fmt.Errorf("GO_WORKER_OUTBOX_ENABLED or GO_WORKER_PUSH_DISPATCH_ENABLED requires a valid GO_WORKER_API_URL: %w", err)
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
