// Package userexport creates a self-service portable JSON archive for a single
// account. Authentication/ownership is enforced by the API adapter; this package
// accepts only the resolved user ID and deliberately excludes credentials,
// reset tokens, VAPID subscription secrets and system-only security records.
// User-linked audit events are included in the export.
package userexport

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"
)

type section struct{ name, query string }

func WriteJSON(ctx context.Context, db *sql.DB, dst io.Writer, userID string) error {
	if db == nil {
		return errors.New("user export requires a database")
	}
	if userID == "" || len(userID) > 128 {
		return errors.New("invalid user ID")
	}
	// A repeatable-read, read-only transaction keeps the export internally
	// consistent while still streaming rows to a bounded temporary file.
	// The API adapter does not send response headers until this function succeeds.
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return fmt.Errorf("begin user export snapshot: %w", err)
	}
	defer tx.Rollback()
	var profile []byte
	if err := tx.QueryRowContext(ctx, `
		SELECT jsonb_build_object(
			'id', u."id",
			'name', u."name",
			'email', u."email",
			'phone', u."phone",
			'emailVerified', u."emailVerified",
			'emailVerifiedAt', u."emailVerifiedAt",
			'provider', u."provider",
			'role', u."role",
			'city', u."city",
			'needsProfileCompletion', u."needsProfileCompletion",
			'bio', u."bio",
			'avatarUrl', u."avatarUrl",
			'isActive', u."isActive",
			'notificationPreferences', u."notificationPreferences",
			'salesCostTrackingEnabled', u."salesCostTrackingEnabled",
			'createdAt', u."createdAt",
			'updatedAt', u."updatedAt"
		)::text
		FROM "users" u WHERE u."id"=$1
	`, userID).Scan(&profile); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return err
		}
		return fmt.Errorf("load user profile: %w", err)
	}
	if !json.Valid(profile) {
		return errors.New("database returned invalid profile JSON")
	}
	sections := []section{
		{"ads", `
			SELECT jsonb_build_object(
				'id', x."id", 'title', x."title", 'description', x."description",
				'price', x."price", 'images', x."images", 'city', x."city",
				'latitude', x."latitude", 'longitude', x."longitude",
				'condition', x."condition", 'isNegotiable', x."isNegotiable",
				'status', x."status", 'expiresAt', x."expiresAt",
				'expirationNotifiedAt', x."expirationNotifiedAt", 'views', x."views",
				'viewsAtLastReport', x."viewsAtLastReport", 'isFeatured', x."isFeatured",
				'isPinned', x."isPinned", 'createdAt', x."createdAt",
				'updatedAt', x."updatedAt", 'userId', x."userId",
				'categoryId', x."categoryId", 'sellerProfileId', x."sellerProfileId",
				'storeId', x."storeId"
			)::text
			FROM "ads" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"
		`},
		{"favorites", `SELECT to_jsonb(x)::text FROM "favorites" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"favoriteLists", `SELECT to_jsonb(x)::text FROM "favorite_lists" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"savedSearches", `SELECT to_jsonb(x)::text FROM "saved_searches" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"notifications", `SELECT to_jsonb(x)::text FROM "notifications" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"quickReplies", `SELECT to_jsonb(x)::text FROM "quick_replies" x WHERE x."userId"=$1 ORDER BY x."sortOrder", x."createdAt", x."id"`},
		{"auditLogs", `SELECT to_jsonb(x)::text FROM "audit_logs" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"userBlocksMade", `SELECT to_jsonb(x)::text FROM "user_blocks" x WHERE x."blockerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"reports", `SELECT to_jsonb(x)::text FROM "reports" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"activities", `SELECT to_jsonb(x)::text FROM "user_activities" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"sellerProfile", `SELECT to_jsonb(x)::text FROM "seller_profiles" x WHERE x."userId"=$1 ORDER BY x."id"`},
		{"stores", `SELECT to_jsonb(x)::text FROM "store_details" x JOIN "seller_profiles" sp ON sp."id"=x."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"products", `SELECT to_jsonb(x)::text FROM "products" x JOIN "store_details" st ON st."id"=x."storeId" JOIN "seller_profiles" sp ON sp."id"=st."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storeCollections", `SELECT to_jsonb(x)::text FROM "store_collections" x JOIN "store_details" st ON st."id"=x."storeId" JOIN "seller_profiles" sp ON sp."id"=st."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storeCollectionProducts", `SELECT to_jsonb(x)::text FROM "store_collection_products" x JOIN "store_collections" sc ON sc."id"=x."collectionId" JOIN "store_details" st ON st."id"=sc."storeId" JOIN "seller_profiles" sp ON sp."id"=st."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."addedAt", x."collectionId", x."productId"`},
		{"coupons", `SELECT to_jsonb(x)::text FROM "coupons" x JOIN "store_details" st ON st."id"=x."storeId" JOIN "seller_profiles" sp ON sp."id"=st."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"promotions", `SELECT to_jsonb(x)::text FROM "promotions" x JOIN "store_details" st ON st."id"=x."storeId" JOIN "seller_profiles" sp ON sp."id"=st."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"serviceProvider", `SELECT to_jsonb(x)::text FROM "service_provider_details" x JOIN "seller_profiles" sp ON sp."id"=x."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"serviceListings", `SELECT to_jsonb(x)::text FROM "service_listings" x JOIN "service_provider_details" pd ON pd."id"=x."providerId" JOIN "seller_profiles" sp ON sp."id"=pd."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"serviceProviderServiceTypes", `SELECT to_jsonb(x)::text FROM "service_provider_service_types" x JOIN "service_provider_details" pd ON pd."id"=x."providerId" JOIN "seller_profiles" sp ON sp."id"=pd."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"providerTimeOff", `SELECT to_jsonb(x)::text FROM "provider_time_off" x JOIN "service_provider_details" pd ON pd."id"=x."providerId" JOIN "seller_profiles" sp ON sp."id"=pd."sellerProfileId" WHERE sp."userId"=$1 ORDER BY x."startDate", x."id"`},
		{"serviceRequests", `SELECT to_jsonb(x)::text FROM "service_requests" x LEFT JOIN "service_listings" sl ON sl."id"=x."listingId" LEFT JOIN "service_provider_details" pd ON pd."id"=sl."providerId" LEFT JOIN "seller_profiles" sp ON sp."id"=pd."sellerProfileId" WHERE x."customerId"=$1 OR sp."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"appointments", `SELECT to_jsonb(x)::text FROM "appointments" x LEFT JOIN "service_provider_details" pd ON pd."id"=x."providerId" LEFT JOIN "seller_profiles" sp ON sp."id"=pd."sellerProfileId" LEFT JOIN "service_requests" sr ON sr."id"=x."requestId" WHERE sp."userId"=$1 OR sr."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"openRequests", `SELECT to_jsonb(x)::text FROM "requests" x WHERE x."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"requestOffersMade", `SELECT to_jsonb(x)::text FROM "request_offers" x WHERE x."offererUserId"=$1 ORDER BY x."createdAt", x."id"`},
		{"requestOffersOnMyRequests", `SELECT to_jsonb(x)::text FROM "request_offers" x JOIN "requests" r ON r."id"=x."requestId" WHERE r."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"conversations", `SELECT to_jsonb(x)::text FROM "conversations" x WHERE x."buyerId"=$1 OR x."sellerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"conversationSettings", `SELECT to_jsonb(x)::text FROM "conversation_user_settings" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"messages", `SELECT to_jsonb(m)::text FROM "messages" m JOIN "conversations" c ON c."id"=m."conversationId" WHERE (c."buyerId"=$1 OR c."sellerId"=$1) AND m."deletedAt" IS NULL ORDER BY m."createdAt", m."id"`},
		{"messagePinsMade", `SELECT to_jsonb(x)::text FROM "message_pins" x WHERE x."pinnedById"=$1 ORDER BY x."createdAt", x."messageId"`},
		{"messageStars", `SELECT to_jsonb(x)::text FROM "message_stars" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."messageId"`},
		{"follows", `SELECT to_jsonb(x)::text FROM "follows" x WHERE x."followerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storeFollows", `SELECT to_jsonb(x)::text FROM "store_followers" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storeMemberships", `SELECT to_jsonb(x)::text FROM "store_members" x WHERE x."userId"=$1 OR x."invitedById"=$1 ORDER BY x."createdAt", x."id"`},
		{"stories", `SELECT to_jsonb(x)::text FROM "stories" x WHERE x."userId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storyViews", `SELECT to_jsonb(x)::text FROM "story_views" x WHERE x."viewerId"=$1 ORDER BY x."viewedAt", x."storyId"`},
		{"sellerRatingsGiven", `SELECT (to_jsonb(x) - 'detachedFromAd')::text FROM "seller_ratings" x WHERE x."raterId"=$1 ORDER BY x."createdAt", x."id"`},
		{"serviceReviewsGiven", `SELECT to_jsonb(x)::text FROM "service_reviews" x WHERE x."raterId"=$1 ORDER BY x."createdAt", x."id"`},
		{"storeReviewsGiven", `SELECT to_jsonb(x)::text FROM "store_reviews" x WHERE x."raterId"=$1 ORDER BY x."createdAt", x."id"`},
		{"salesCustomers", `SELECT to_jsonb(x)::text FROM "sales_customers" x WHERE x."sellerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"sales", `SELECT to_jsonb(x)::text FROM "sale_records" x WHERE x."sellerId"=$1 OR x."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"saleItems", `SELECT to_jsonb(x)::text FROM "sale_items" x JOIN "sale_records" sr ON sr."id"=x."saleId" WHERE sr."sellerId"=$1 OR sr."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"salePayments", `SELECT to_jsonb(x)::text FROM "sale_payments" x JOIN "sale_records" sr ON sr."id"=x."saleId" WHERE sr."sellerId"=$1 OR sr."customerId"=$1 ORDER BY x."paidAt", x."saleId"`},
		{"saleInstallments", `SELECT to_jsonb(x)::text FROM "sale_installments" x JOIN "sale_records" sr ON sr."id"=x."saleId" WHERE sr."sellerId"=$1 OR sr."customerId"=$1 ORDER BY x."dueDate", x."saleId"`},
		{"saleReturns", `SELECT to_jsonb(x)::text FROM "sale_returns" x JOIN "sale_records" sr ON sr."id"=x."saleId" WHERE sr."sellerId"=$1 OR sr."customerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"salesAuditLog", `SELECT to_jsonb(x)::text FROM "sales_audit_log" x WHERE x."sellerId"=$1 OR x."actorId"=$1 ORDER BY x."createdAt", x."id"`},
		{"marketplaceOrders", `SELECT to_jsonb(x)::text FROM "marketplace_orders" x WHERE x."buyerId"=$1 OR x."sellerId"=$1 ORDER BY x."createdAt", x."id"`},
		{"marketplaceOrderItems", `SELECT to_jsonb(x)::text FROM "marketplace_order_items" x JOIN "marketplace_orders" o ON o."id"=x."orderId" WHERE o."buyerId"=$1 OR o."sellerId"=$1 ORDER BY x."createdAt", x."id"`},
	}
	if _, err := io.WriteString(dst, `{"format":"marketplat-user-export-v1","exportedAt":`); err != nil {
		return err
	}
	stamp, _ := json.Marshal(time.Now().UTC().Format(time.RFC3339Nano))
	if _, err := dst.Write(stamp); err != nil {
		return err
	}
	if _, err := io.WriteString(dst, `,"user":`); err != nil {
		return err
	}
	if _, err := dst.Write(profile); err != nil {
		return err
	}
	if _, err := io.WriteString(dst, `,"data":{`); err != nil {
		return err
	}
	for i, item := range sections {
		if i > 0 {
			if _, err := io.WriteString(dst, ","); err != nil {
				return err
			}
		}
		name, _ := json.Marshal(item.name)
		if _, err := dst.Write(name); err != nil {
			return err
		}
		if _, err := io.WriteString(dst, ":["); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, item.query, userID)
		if err != nil {
			return fmt.Errorf("export section %s: %w", item.name, err)
		}
		first := true
		for rows.Next() {
			var raw []byte
			if err := rows.Scan(&raw); err != nil {
				_ = rows.Close()
				return fmt.Errorf("scan export section %s: %w", item.name, err)
			}
			if !json.Valid(raw) {
				_ = rows.Close()
				return fmt.Errorf("invalid JSON in export section %s", item.name)
			}
			if !first {
				if _, err := io.WriteString(dst, ","); err != nil {
					_ = rows.Close()
					return err
				}
			}
			if _, err := dst.Write(raw); err != nil {
				_ = rows.Close()
				return err
			}
			first = false
		}
		rowsErr, closeErr := rows.Err(), rows.Close()
		if rowsErr != nil {
			return fmt.Errorf("iterate export section %s: %w", item.name, rowsErr)
		}
		if closeErr != nil {
			return fmt.Errorf("close export section %s: %w", item.name, closeErr)
		}
		if _, err := io.WriteString(dst, "]"); err != nil {
			return err
		}
	}
	if _, err := io.WriteString(dst, `}}`); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit user export snapshot: %w", err)
	}
	return nil
}
