package main

import (
	"strings"
	"testing"
	"time"

	"marketplat/apps/go-worker/internal/analyticsretention"
	"marketplat/apps/go-worker/internal/failedtaskretention"
)

// workerEnvNames lists every variable loadConfig (directly or through
// rediswire) reads, so each test starts from a known-empty environment.
var workerEnvNames = []string{
	"GO_WORKER_DATABASE_URL", "DIRECT_URL", "DATABASE_URL", "GO_WORKER_TOKEN",
	"GO_WORKER_OUTBOX_ENABLED", "GO_WORKER_PUSH_DISPATCH_ENABLED", "GO_WORKER_EMAIL_OUTBOX_ENABLED", "GO_WORKER_NOTIFICATION_QUEUE_ENABLED", "GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED", "GO_WORKER_FAILED_TASK_REPLAY_ENABLED", "GO_WORKER_ADMIN_STATS_SNAPSHOT_ENABLED", "EMAIL_OUTBOX_ENCRYPTION_KEY",
	"RESEND_API_KEY", "GMAIL_USER", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN",
	"SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM_EMAIL", "SMTP_FROM_NAME", "SMTP_SECURE",
	"VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT",
	"GO_WORKER_SEARCH_INDEX_ENABLED", "GO_WORKER_RECOMMENDATION_INDEX_ENABLED",
	"ANALYTICS_RETENTION_DAYS", "ANALYTICS_RETENTION_BATCH_SIZE", "FAILED_TASK_RETENTION_DAYS", "CONVERSATION_RETENTION_DAYS", "MARKETPLACE_ORDER_PENDING_TTL_HOURS", "DB_MAX_OPEN_CONNS",
	"GO_WORKER_API_URL", "GO_WORKER_ADDR",
	"GO_WORKER_INTERNAL_FLUSH_ENABLED", "GO_WORKER_INTERNAL_FLUSH_INTERVAL_SECONDS",
	"GO_WORKER_INTERNAL_SCHEDULER_ENABLED", "GO_WORKER_INTERNAL_SCHEDULER_INTERVAL_SECONDS",
	"GO_WORKER_BUFFER_REDIS_URL", "REDIS_BUFFER_URL", "GO_WORKER_REDIS_URL", "REDIS_URL",
	"GO_WORKER_BUFFER_REDIS_HOST", "GO_WORKER_REDIS_HOST", "REDIS_HOST",
	"GO_WORKER_WEBHOOK_URL", "GO_WORKER_WEBHOOK_SECRET",
	"GO_WORKER_CACHE_REDIS_URL", "REDIS_CACHE_URL", "GO_WORKER_CACHE_REDIS_HOST", "REDIS_CACHE_HOST",
	"GO_WORKER_PRESENCE_REDIS_URL", "REDIS_PRESENCE_URL", "GO_WORKER_PRESENCE_REDIS_USERNAME", "GO_WORKER_PRESENCE_REDIS_PASSWORD", "FRONTEND_URL", "NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES",
}

func resetWorkerEnv(t *testing.T) {
	t.Helper()
	for _, name := range workerEnvNames {
		t.Setenv(name, "")
	}
}

func setMinimalWorkerEnv(t *testing.T) {
	t.Helper()
	resetWorkerEnv(t)
	t.Setenv("DATABASE_URL", "postgresql://user:pass@db.example:5432/app")
	t.Setenv("GO_WORKER_TOKEN", "secret")
}

func TestLoadConfigRequiresDatabaseURLAndToken(t *testing.T) {
	resetWorkerEnv(t)
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error when the database URL and token are missing")
	}

	t.Setenv("DATABASE_URL", "postgresql://user:pass@db.example:5432/app")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error when the token is missing")
	}
}

func TestLoadConfigAppliesDefaults(t *testing.T) {
	setMinimalWorkerEnv(t)
	cfg, err := loadConfig()
	if err != nil {
		t.Fatalf("loadConfig returned unexpected error: %v", err)
	}
	if cfg.Addr != defaultListenAddr {
		t.Fatalf("Addr = %q, want %q", cfg.Addr, defaultListenAddr)
	}
	if cfg.RetentionDays != defaultRetentionDays {
		t.Fatalf("RetentionDays = %d, want %d", cfg.RetentionDays, defaultRetentionDays)
	}
	if cfg.BatchSize != analyticsretention.DefaultBatchSize {
		t.Fatalf("BatchSize = %d, want %d", cfg.BatchSize, analyticsretention.DefaultBatchSize)
	}
	if cfg.FailedTaskRetentionDays != failedtaskretention.DefaultRetentionDays {
		t.Fatalf("FailedTaskRetentionDays = %d, want %d", cfg.FailedTaskRetentionDays, failedtaskretention.DefaultRetentionDays)
	}
	if cfg.ConversationRetentionDays != defaultConversationRetentionDays {
		t.Fatalf("ConversationRetentionDays = %d, want %d", cfg.ConversationRetentionDays, defaultConversationRetentionDays)
	}
	if cfg.MarketplaceOrderPendingTTLHours != 0 {
		t.Fatalf("MarketplaceOrderPendingTTLHours = %d, want disabled default 0", cfg.MarketplaceOrderPendingTTLHours)
	}
	if cfg.MaxOpenConns != defaultMaxOpenConns {
		t.Fatalf("MaxOpenConns = %d, want %d", cfg.MaxOpenConns, defaultMaxOpenConns)
	}
	if cfg.EmailFallbackGapMinutes != 60 {
		t.Fatalf("EmailFallbackGapMinutes = %d, want 60", cfg.EmailFallbackGapMinutes)
	}
	if cfg.OutboxEnabled || cfg.PushDispatchEnabled || cfg.EmailOutboxEnabled || cfg.NotificationQueueEnabled || cfg.NativeEmailFallbackEnabled || cfg.FailedTaskReplayEnabled || cfg.AdminStatsSnapshotEnabled || cfg.SearchIndexEnabled || cfg.RecommendationIndexEnabled || cfg.WebhookEnabled {
		t.Fatal("optional background workers must be disabled by default")
	}
	if cfg.Token != "secret" {
		t.Fatalf("Token = %q, want secret", cfg.Token)
	}
}

func TestLoadConfigNewWorkerFlagsAreOptInAndValidated(t *testing.T) {
	setMinimalWorkerEnv(t)
	cfg, err := loadConfig()
	if err != nil {
		t.Fatalf("default config: %v", err)
	}
	if cfg.FailedTaskReplayEnabled || cfg.AdminStatsSnapshotEnabled {
		t.Fatal("failed-task replay and frequent admin snapshots must be disabled by default")
	}

	t.Setenv("GO_WORKER_FAILED_TASK_REPLAY_ENABLED", "true")
	t.Setenv("GO_WORKER_ADMIN_STATS_SNAPSHOT_ENABLED", "true")
	t.Setenv("GO_WORKER_API_URL", "https://api.example.test")
	cfg, err = loadConfig()
	if err != nil {
		t.Fatalf("valid enabled config: %v", err)
	}
	if !cfg.FailedTaskReplayEnabled || !cfg.AdminStatsSnapshotEnabled {
		t.Fatal("expected both opt-in flags to be enabled")
	}

	setMinimalWorkerEnv(t)
	t.Setenv("GO_WORKER_FAILED_TASK_REPLAY_ENABLED", "invalid")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected invalid failed-task replay flag to fail validation")
	}
}

func TestLoadConfigSearchIndexRequirements(t *testing.T) {
	t.Run("requires a spare connection", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_SEARCH_INDEX_ENABLED", "true")
		t.Setenv("DB_MAX_OPEN_CONNS", "1")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 2") {
			t.Fatalf("expected pool-size validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		cfg, err := loadConfig()
		if err != nil || !cfg.SearchIndexEnabled {
			t.Fatalf("valid config should enable search index, cfg=%+v err=%v", cfg, err)
		}
	})
	t.Run("reserves a connection alongside outbox", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_SEARCH_INDEX_ENABLED", "true")
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 3") {
			t.Fatalf("expected one additional pool connection, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("three connections should satisfy outbox plus search index: %v", err)
		}
	})
}

func TestLoadConfigRecommendationIndexRequirements(t *testing.T) {
	t.Run("disabled by default", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		cfg, err := loadConfig()
		if err != nil {
			t.Fatalf("loadConfig returned unexpected error: %v", err)
		}
		if cfg.RecommendationIndexEnabled {
			t.Fatal("recommendation index must remain opt-in")
		}
	})
	t.Run("requires at least two connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_RECOMMENDATION_INDEX_ENABLED", "true")
		t.Setenv("DB_MAX_OPEN_CONNS", "1")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 2") {
			t.Fatalf("expected pool-size validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		cfg, err := loadConfig()
		if err != nil || !cfg.RecommendationIndexEnabled {
			t.Fatalf("valid config should enable recommendation index, cfg=%+v err=%v", cfg, err)
		}
	})
	t.Run("rejects invalid boolean", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_RECOMMENDATION_INDEX_ENABLED", "sometimes")
		if _, err := loadConfig(); err == nil {
			t.Fatal("expected invalid recommendation index boolean to be rejected")
		}
	})
	t.Run("reserves an extra connection alongside outbox", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_RECOMMENDATION_INDEX_ENABLED", "true")
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 3") {
			t.Fatalf("expected one additional pool connection, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("three connections should satisfy outbox plus recommendation index: %v", err)
		}
	})
	t.Run("reserves an extra connection for all workers", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_RECOMMENDATION_INDEX_ENABLED", "true")
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("GO_WORKER_PUSH_DISPATCH_ENABLED", "true")
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://example.com/webhook")
		t.Setenv("GO_WORKER_WEBHOOK_SECRET", "test-webhook-secret-0123456789abcdef")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "5")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 6") {
			t.Fatalf("expected six-connection minimum, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "6")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("six connections should satisfy all workers plus recommendation index: %v", err)
		}
	})
}

func TestLoadConfigStripsPrismaOnlyConnectionParameters(t *testing.T) {
	setMinimalWorkerEnv(t)
	t.Setenv("DATABASE_URL", "postgresql://user:pass@db.example:5432/app?schema=public&sslmode=require&connection_limit=5&pgbouncer=true")
	cfg, err := loadConfig()
	if err != nil {
		t.Fatalf("loadConfig returned unexpected error: %v", err)
	}
	if !strings.Contains(cfg.DatabaseURL, "sslmode=require") {
		t.Fatalf("DatabaseURL lost sslmode: %s", cfg.DatabaseURL)
	}
	for _, forbidden := range []string{"schema=", "connection_limit=", "pgbouncer="} {
		if strings.Contains(cfg.DatabaseURL, forbidden) {
			t.Fatalf("DatabaseURL still contains %s: %s", forbidden, cfg.DatabaseURL)
		}
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	cases := []struct {
		name  string
		key   string
		value string
	}{
		{name: "retention too low", key: "ANALYTICS_RETENTION_DAYS", value: "0"},
		{name: "retention too high", key: "ANALYTICS_RETENTION_DAYS", value: "3651"},
		{name: "retention not a number", key: "ANALYTICS_RETENTION_DAYS", value: "ninety"},
		{name: "batch too high", key: "ANALYTICS_RETENTION_BATCH_SIZE", value: "50001"},
		{name: "pool too large", key: "DB_MAX_OPEN_CONNS", value: "17"},
		{name: "pool too small", key: "DB_MAX_OPEN_CONNS", value: "0"},
		{name: "bad boolean", key: "GO_WORKER_OUTBOX_ENABLED", value: "maybe"},
		{name: "non-postgres URL", key: "DATABASE_URL", value: "mysql://user:pass@db.example/app"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			setMinimalWorkerEnv(t)
			t.Setenv(tc.key, tc.value)
			if _, err := loadConfig(); err == nil {
				t.Fatalf("expected %s=%q to be rejected", tc.key, tc.value)
			}
		})
	}
}

func TestLoadConfigOutboxRequirements(t *testing.T) {
	t.Run("needs cache redis", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		_, err := loadConfig()
		if err == nil || !strings.Contains(err.Error(), "cache Redis") {
			t.Fatalf("expected a cache Redis error, got %v", err)
		}
	})

	t.Run("needs API URL", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		_, err := loadConfig()
		if err == nil || !strings.Contains(err.Error(), "GO_WORKER_API_URL") {
			t.Fatalf("expected an API URL error, got %v", err)
		}
	})

	t.Run("valid", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000/")
		cfg, err := loadConfig()
		if err != nil {
			t.Fatalf("loadConfig returned unexpected error: %v", err)
		}
		if cfg.APIBaseURL != "http://localhost:3000" {
			t.Fatalf("APIBaseURL = %q, want normalised origin", cfg.APIBaseURL)
		}
	})

	t.Run("outbox plus push needs four connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("GO_WORKER_PUSH_DISPATCH_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		if _, err := loadConfig(); err == nil {
			t.Fatal("expected outbox plus push dispatch to require at least four connections")
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "4")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("four connections should be accepted, got %v", err)
		}
	})
}

func TestLoadConfigEmailOutboxRequirements(t *testing.T) {
	setMinimalWorkerEnv(t)
	t.Setenv("GO_WORKER_EMAIL_OUTBOX_ENABLED", "true")
	if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "EMAIL_OUTBOX_ENCRYPTION_KEY") {
		t.Fatalf("expected missing encryption key to be rejected, got %v", err)
	}
	t.Setenv("EMAIL_OUTBOX_ENCRYPTION_KEY", strings.Repeat("A", 43))
	cfg, err := loadConfig()
	if err != nil || cfg.EmailOutboxEnabled || !strings.Contains(cfg.EmailOutboxDisabledReason, "no complete") {
		t.Fatalf("email outbox without a provider should be disabled cleanly, cfg=%+v err=%v", cfg, err)
	}
	t.Setenv("RESEND_API_KEY", "test-resend-key")
	t.Setenv("SMTP_FROM_EMAIL", "noreply@example.com")
	cfg, err = loadConfig()
	if err != nil || !cfg.EmailOutboxEnabled {
		t.Fatalf("valid email outbox config should load, cfg=%+v err=%v", cfg, err)
	}

	t.Run("email plus outbox requires three connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_EMAIL_OUTBOX_ENABLED", "true")
		t.Setenv("EMAIL_OUTBOX_ENCRYPTION_KEY", strings.Repeat("A", 43))
		t.Setenv("RESEND_API_KEY", "test-resend-key")
		t.Setenv("SMTP_FROM_EMAIL", "noreply@example.com")
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 3") {
			t.Fatalf("expected email plus outbox pool validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("three connections should satisfy email plus outbox: %v", err)
		}
	})
	t.Run("email plus outbox and push requires five connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_EMAIL_OUTBOX_ENABLED", "true")
		t.Setenv("EMAIL_OUTBOX_ENCRYPTION_KEY", strings.Repeat("A", 43))
		t.Setenv("RESEND_API_KEY", "test-resend-key")
		t.Setenv("SMTP_FROM_EMAIL", "noreply@example.com")
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("GO_WORKER_PUSH_DISPATCH_ENABLED", "true")
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "4")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 5") {
			t.Fatalf("expected email plus outbox and push pool validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "5")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("five connections should satisfy email plus outbox and push: %v", err)
		}
	})
}

func TestNormalizeDatabaseURLRejectsUnsupportedSchemes(t *testing.T) {
	if _, err := normalizeDatabaseURL("http://example.com/db"); err == nil {
		t.Fatal("expected a non-postgres scheme to be rejected")
	}
	if _, err := normalizeDatabaseURL("postgres://user:pass@db.example/app?sslmode=require"); err != nil {
		t.Fatalf("postgres:// should be accepted, got %v", err)
	}
}

func TestLoadConfigWebhookRequiresValidURLAndSecret(t *testing.T) {
	t.Run("missing secret", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://hooks.example.com/marketplat")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "configured together") {
			t.Fatalf("expected URL+secret pair validation, got %v", err)
		}
	})
	t.Run("weak secret", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://hooks.example.com/marketplat")
		t.Setenv("GO_WORKER_WEBHOOK_SECRET", "too-short")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 32") {
			t.Fatalf("expected minimum secret validation, got %v", err)
		}
	})
	t.Run("valid webhook requires two database connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://hooks.example.com/marketplat")
		t.Setenv("GO_WORKER_WEBHOOK_SECRET", strings.Repeat("s", 32))
		t.Setenv("DB_MAX_OPEN_CONNS", "1")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 2") {
			t.Fatalf("expected webhook connection pool validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		cfg, err := loadConfig()
		if err != nil || !cfg.WebhookEnabled {
			t.Fatalf("valid webhook config should enable worker, cfg=%+v err=%v", cfg, err)
		}
	})

	t.Run("push plus webhook requires three connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_PUSH_DISPATCH_ENABLED", "true")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://hooks.example.com/marketplat")
		t.Setenv("GO_WORKER_WEBHOOK_SECRET", strings.Repeat("s", 32))
		t.Setenv("DB_MAX_OPEN_CONNS", "2")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 3") {
			t.Fatalf("expected push + webhook pool validation, got %v", err)
		}
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("three connections should be accepted, got %v", err)
		}
	})

	t.Run("all three workers require five connections", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_OUTBOX_ENABLED", "true")
		t.Setenv("GO_WORKER_PUSH_DISPATCH_ENABLED", "true")
		t.Setenv("GO_WORKER_WEBHOOK_URL", "https://hooks.example.com/marketplat")
		t.Setenv("GO_WORKER_WEBHOOK_SECRET", strings.Repeat("s", 32))
		t.Setenv("REDIS_URL", "redis://localhost:6379")
		t.Setenv("GO_WORKER_API_URL", "http://localhost:3000")
		t.Setenv("DB_MAX_OPEN_CONNS", "4")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "at least 5") {
			t.Fatalf("expected all-worker connection pool validation, got %v", err)
		}
	})
}

func TestLoadConfigInternalFlushIsOptInAndRequiresRedis(t *testing.T) {
	setMinimalWorkerEnv(t)
	cfg, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.InternalFlushEnabled {
		t.Fatal("internal flush must be disabled by default")
	}
	if cfg.InternalFlushInterval != defaultInternalFlushSeconds*time.Second {
		t.Fatalf("interval = %v", cfg.InternalFlushInterval)
	}

	t.Setenv("GO_WORKER_INTERNAL_FLUSH_ENABLED", "true")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error when internal flush is enabled without Redis")
	}
	t.Setenv("REDIS_HOST", "redis.example")
	if _, err := loadConfig(); err != nil {
		t.Fatalf("enabled with Redis should load: %v", err)
	}
	t.Setenv("GO_WORKER_INTERNAL_FLUSH_INTERVAL_SECONDS", "5")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error for an interval below 10 seconds")
	}
}

func TestLoadConfigFailedTaskRetentionRange(t *testing.T) {
	for _, value := range []string{"0", "3651", "thirty"} {
		t.Run(value, func(t *testing.T) {
			setMinimalWorkerEnv(t)
			t.Setenv("FAILED_TASK_RETENTION_DAYS", value)
			if _, err := loadConfig(); err == nil {
				t.Fatalf("expected invalid FAILED_TASK_RETENTION_DAYS %q to fail", value)
			}
		})
	}
}

func TestLoadConfigPlatformJobOptionBounds(t *testing.T) {
	t.Run("conversation retention minimum and maximum", func(t *testing.T) {
		for _, value := range []string{"29", "3651", "invalid"} {
			setMinimalWorkerEnv(t)
			t.Setenv("CONVERSATION_RETENTION_DAYS", value)
			if _, err := loadConfig(); err == nil {
				t.Fatalf("expected CONVERSATION_RETENTION_DAYS=%q to be rejected", value)
			}
		}
	})
	t.Run("marketplace pending order TTL bounds", func(t *testing.T) {
		for _, value := range []string{"-1", "721", "invalid"} {
			setMinimalWorkerEnv(t)
			t.Setenv("MARKETPLACE_ORDER_PENDING_TTL_HOURS", value)
			if _, err := loadConfig(); err == nil {
				t.Fatalf("expected MARKETPLACE_ORDER_PENDING_TTL_HOURS=%q to be rejected", value)
			}
		}
		setMinimalWorkerEnv(t)
		t.Setenv("MARKETPLACE_ORDER_PENDING_TTL_HOURS", "48")
		cfg, err := loadConfig()
		if err != nil || cfg.MarketplaceOrderPendingTTLHours != 48 {
			t.Fatalf("valid 48h TTL should load, cfg=%+v err=%v", cfg, err)
		}
	})
}

func TestLoadConfigNotificationQueuePoolCapacity(t *testing.T) {
	t.Run("rejects a pool smaller than bounded delivery plus heartbeat", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_NOTIFICATION_QUEUE_ENABLED", "true")
		t.Setenv("DB_MAX_OPEN_CONNS", "3")
		_, err := loadConfig()
		if err == nil || !strings.Contains(err.Error(), "requires DB_MAX_OPEN_CONNS of at least 4") {
			t.Fatalf("expected a four-connection minimum, got %v", err)
		}
	})

	t.Run("accepts the bounded notification queue pool", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_NOTIFICATION_QUEUE_ENABLED", "true")
		t.Setenv("DB_MAX_OPEN_CONNS", "4")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		if _, err := loadConfig(); err != nil {
			t.Fatalf("four connections should satisfy the notification queue: %v", err)
		}
	})
}

func TestLoadConfigNativeEmailFallbackRequirements(t *testing.T) {
	t.Run("requires notification queue and email outbox", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED", "true")
		cfg, err := loadConfig()
		if err != nil {
			t.Fatalf("missing optional native prerequisites should not stop the worker: %v", err)
		}
		if cfg.NativeEmailFallbackEnabled || !strings.Contains(cfg.NativeEmailFallbackDisabledReason, "notification queue and email outbox") {
			t.Fatalf("expected native fallback to disable with a clear reason, cfg=%+v", cfg)
		}
	})

	t.Run("requires presence redis and a valid frontend URL", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED", "true")
		t.Setenv("GO_WORKER_NOTIFICATION_QUEUE_ENABLED", "true")
		t.Setenv("GO_WORKER_EMAIL_OUTBOX_ENABLED", "true")
		t.Setenv("EMAIL_OUTBOX_ENCRYPTION_KEY", strings.Repeat("A", 43))
		t.Setenv("RESEND_API_KEY", "test-resend-key")
		t.Setenv("SMTP_FROM_EMAIL", "noreply@example.com")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		t.Setenv("DB_MAX_OPEN_CONNS", "6")
		cfg, err := loadConfig()
		if err != nil || cfg.NativeEmailFallbackEnabled || !strings.Contains(cfg.NativeEmailFallbackDisabledReason, "REDIS_PRESENCE_URL") {
			t.Fatalf("expected missing presence Redis to disable native fallback only, cfg=%+v err=%v", cfg, err)
		}
		t.Setenv("REDIS_PRESENCE_URL", "redis://localhost:6379")
		cfg, err = loadConfig()
		if err != nil || cfg.NativeEmailFallbackEnabled || !strings.Contains(cfg.NativeEmailFallbackDisabledReason, "FRONTEND_URL") {
			t.Fatalf("expected missing frontend URL to disable native fallback only, cfg=%+v err=%v", cfg, err)
		}
		t.Setenv("FRONTEND_URL", "javascript:alert(1)")
		cfg, err = loadConfig()
		if err != nil || cfg.NativeEmailFallbackEnabled || !strings.Contains(cfg.NativeEmailFallbackDisabledReason, "absolute http(s) URL") {
			t.Fatalf("expected invalid frontend URL to disable native fallback only, cfg=%+v err=%v", cfg, err)
		}
	})

	t.Run("accepts a complete opt-in configuration", func(t *testing.T) {
		setMinimalWorkerEnv(t)
		t.Setenv("GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED", "true")
		t.Setenv("GO_WORKER_NOTIFICATION_QUEUE_ENABLED", "true")
		t.Setenv("GO_WORKER_EMAIL_OUTBOX_ENABLED", "true")
		t.Setenv("EMAIL_OUTBOX_ENCRYPTION_KEY", strings.Repeat("A", 43))
		t.Setenv("RESEND_API_KEY", "test-resend-key")
		t.Setenv("SMTP_FROM_EMAIL", "noreply@example.com")
		t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
		t.Setenv("DB_MAX_OPEN_CONNS", "6")
		t.Setenv("REDIS_PRESENCE_URL", "rediss://presence.example.com:6380")
		t.Setenv("FRONTEND_URL", "https://market.example")
		t.Setenv("NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES", "75")
		cfg, err := loadConfig()
		if err != nil {
			t.Fatalf("complete native fallback config should be accepted: %v", err)
		}
		if !cfg.NativeEmailFallbackEnabled || cfg.NativeEmailFallbackDisabledReason != "" || !cfg.NotificationQueueEnabled || !cfg.EmailOutboxEnabled {
			t.Fatal("expected native fallback and both prerequisite workers enabled")
		}
		if cfg.PresenceRedis == nil || !cfg.PresenceRedis.TLS {
			t.Fatal("expected a TLS presence Redis config")
		}
		if cfg.EmailFallbackGapMinutes != 75 {
			t.Fatalf("EmailFallbackGapMinutes = %d, want 75", cfg.EmailFallbackGapMinutes)
		}
	})
}

func TestLoadConfigInternalScheduler(t *testing.T) {
	setMinimalWorkerEnv(t)
	cfg, err := loadConfig()
	if err != nil {
		t.Fatalf("default config should load: %v", err)
	}
	if cfg.InternalSchedulerEnabled {
		t.Fatal("internal scheduler must be disabled by default")
	}
	if cfg.InternalSchedulerInterval != defaultInternalSchedulerSeconds*time.Second {
		t.Fatalf("interval = %v, want %v", cfg.InternalSchedulerInterval, defaultInternalSchedulerSeconds*time.Second)
	}

	t.Setenv("GO_WORKER_INTERNAL_SCHEDULER_ENABLED", "true")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error when the internal scheduler is enabled without a valid GO_WORKER_API_URL")
	}
	t.Setenv("GO_WORKER_API_URL", "https://api.example.com")
	if _, err := loadConfig(); err != nil {
		t.Fatalf("enabled with a valid API URL should load: %v", err)
	}
	t.Setenv("GO_WORKER_INTERNAL_SCHEDULER_INTERVAL_SECONDS", "30")
	if _, err := loadConfig(); err == nil {
		t.Fatal("expected an error for an interval below 60 seconds")
	}
}
