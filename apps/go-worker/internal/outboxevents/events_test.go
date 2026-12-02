package outboxevents

import (
	"context"
	"errors"
	"testing"
)

func TestRunRejectsMissingLeaseIdentityBeforeDatabaseAccess(t *testing.T) {
	_, err := Run(context.Background(), nil, Request{EventID: "", WorkerID: "worker"})
	if err == nil {
		t.Fatal("expected missing event id to fail")
	}
	if errors.Is(err, ErrEventNotOwned) {
		t.Fatal("validation error must not be reported as a lease conflict")
	}
}

func TestCacheGenerationWorkerRejectsMissingLeaseIdentityBeforeDatabaseAccess(t *testing.T) {
	_, err := RunWithCacheRedis(context.Background(), nil, Request{EventID: "", WorkerID: "worker"}, nil)
	if err == nil {
		t.Fatal("expected missing event id to fail")
	}
	if errors.Is(err, ErrEventNotOwned) {
		t.Fatal("validation error must not be reported as a lease conflict")
	}
}

func TestCacheGenerationWorkerPoolRejectsMissingLeaseIdentityBeforeDatabaseAccess(t *testing.T) {
	_, err := RunWithCacheRedisPool(context.Background(), nil, Request{EventID: "", WorkerID: "worker"}, nil)
	if err == nil {
		t.Fatal("expected missing event id to fail")
	}
	if errors.Is(err, ErrEventNotOwned) {
		t.Fatal("validation error must not be reported as a lease conflict")
	}
}

func TestLoadNotificationsValidatesEventIDAndPageSizeBeforeDatabaseAccess(t *testing.T) {
	if _, _, err := LoadNotifications(context.Background(), nil, "", "", 50); err == nil {
		t.Fatal("expected empty event id to be rejected")
	}
	if _, _, err := LoadNotifications(context.Background(), nil, "event-1", "", 0); err == nil {
		t.Fatal("expected zero page size to be rejected")
	}
	if _, _, err := LoadNotifications(context.Background(), nil, "event-1", "", 501); err == nil {
		t.Fatal("expected oversized page size to be rejected")
	}
}

func TestSupportedEventTypesAreExplicit(t *testing.T) {
	if UserActivityEvent != "USER_ACTIVITY_RECORD" ||
		FollowedActivityEvent != "FOLLOWED_ACTIVITY_NOTIFICATION" ||
		SavedSearchMatchEvent != "SAVED_SEARCH_MATCH_NOTIFICATION" ||
		SavedSearchMatchScanEvent != "SAVED_SEARCH_MATCH_SCAN" ||
		MarketplaceOrderEvent != "MARKETPLACE_ORDER_NOTIFICATION" ||
		CacheGenerationBumpEvent != "CACHE_GENERATION_BUMP" {
		t.Fatal("outbox event contract changed unexpectedly")
	}
}

func TestShouldKeepNotificationFanoutLeaseByExecutionMode(t *testing.T) {
	if !shouldKeepNotificationFanoutLease(SavedSearchMatchEvent, Request{WorkerID: "express-outbox-1"}) {
		t.Fatal("Express compatibility path must retain its lease for synchronous fan-out")
	}
	if !shouldKeepNotificationFanoutLease(FollowedActivityEvent, Request{WorkerID: "express-outbox-1"}) {
		t.Fatal("Express compatibility path must retain its lease for followed-activity fan-out")
	}
	if !shouldKeepNotificationFanoutLease(SavedSearchMatchScanEvent, Request{WorkerID: "express-outbox-1"}) {
		t.Fatal("Express compatibility path must retain its lease for saved-search scan fan-out")
	}
	if shouldKeepNotificationFanoutLease(SavedSearchMatchEvent, Request{WorkerID: "go-outbox-1", DeferNotificationFanout: true}) {
		t.Fatal("native Go worker must release the event lease for independent fan-out")
	}
	if !shouldKeepNotificationFanoutLease(MarketplaceOrderEvent, Request{WorkerID: "express-outbox-1"}) {
		t.Fatal("Express compatibility path must retain its lease for marketplace-order fan-out")
	}
	if shouldKeepNotificationFanoutLease(UserActivityEvent, Request{WorkerID: "express-outbox-1"}) {
		t.Fatal("events without notification fan-out must not retain their lease")
	}
}
