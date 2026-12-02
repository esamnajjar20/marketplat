package main

import (
	"testing"

	"marketplat/apps/go-worker/internal/analyticsrollup"
	"marketplat/apps/go-worker/internal/fraudmonitor"
	"marketplat/apps/go-worker/internal/inventorymonitor"
	"marketplat/apps/go-worker/internal/recommendationindex"
	"marketplat/apps/go-worker/internal/searchindex"
)

func TestAdvisoryLockIDsAreUniqueAcrossWorkerJobs(t *testing.T) {
	locks := map[int64]string{
		analyticsRetentionLockID:           "analytics retention",
		authTokenRetentionLockID:           "auth token retention",
		notificationRetentionLockID:        "notification retention",
		failedTaskRetentionLockID:          "failed task retention",
		notificationDigestLockID:           "notification digest",
		weeklyAdViewsLockID:                "weekly ad views",
		weeklyStoreViewsLockID:             "weekly store views",
		weeklyServiceViewsLockID:           "weekly service views",
		sellerResponseMetricsLockID:        "seller response metrics",
		salesDailyReminderLockID:           "daily sales reminder",
		salesDebtReminderLockID:            "sales debt reminder",
		salesInstallmentLockID:             "sales installments",
		weeklySalesReportLockID:            "weekly sales report",
		activityBufferLockID:               "activity buffer",
		viewsBufferLockID:                  "views buffer",
		openRequestExpiryLockID:            "open request expiry",
		staleBoostDemotionLockID:           "stale boost demotion",
		serviceRequestExpiryLockID:         "service request expiry",
		adExpiryLockID:                     "ad expiry",
		storyCleanupLockID:                 "story cleanup",
		promotionLifecycleLockID:           "promotion lifecycle",
		mediaCleanupLockID:                 "media cleanup",
		adminStatsSnapshotLockID:           "admin statistics snapshot",
		counterReconciliationLockID:        "counter reconciliation",
		conversationRetentionLockID:        "conversation retention",
		couponExpiryLockID:                 "coupon expiry",
		marketplaceOrderExpiryLockID:       "marketplace order expiry",
		failedTaskReplayLockID:             "failed task replay",
		analyticsBufferLockID:              "analytics buffer",
		analyticsrollup.AdvisoryLockID:     "analytics rollup",
		fraudmonitor.AdvisoryLockID:        "fraud monitor",
		inventorymonitor.AdvisoryLockID:    "inventory monitor",
		searchindex.AdvisoryLockID:         "search index",
		recommendationindex.AdvisoryLockID: "recommendation index",
	}
	seen := make(map[int64]string, len(locks))
	for id, name := range locks {
		if id == 0 {
			t.Errorf("%s has an empty advisory lock ID", name)
		}
		if previous, exists := seen[id]; exists {
			t.Errorf("advisory lock ID %d is shared by %s and %s", id, previous, name)
		}
		seen[id] = name
	}
}
