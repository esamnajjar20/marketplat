package outboxevents

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// MarketplaceOrderEvent is the Outbox type written by the marketplace-orders
// service. It ports processMarketplaceOrderNotificationEvent from the Express
// outbox worker: recipients, Arabic copy, the `storeUpdates` preference rule,
// idempotency keys and push-dispatch payloads are kept identical so Go and the
// Express fallback are interchangeable for the same event.
const MarketplaceOrderEvent = "MARKETPLACE_ORDER_NOTIFICATION"

type marketplaceOrderPayload struct {
	Event     string `json:"event"`
	OrderID   string `json:"orderId"`
	BuyerID   string `json:"buyerId"`
	SellerID  string `json:"sellerId"`
	StoreName string `json:"storeName"`
	Status    string `json:"status"`
	Total     string `json:"total"`
	Currency  string `json:"currency"`
	ActorID   string `json:"actorId"`
}

type orderRecipient struct {
	UserID string `json:"userId"`
	Type   string `json:"type"`
	Title  string `json:"title"`
	Body   string `json:"body"`
	Event  string `json:"event"`
}

type orderStatusCopy struct {
	title string
	label string
}

var orderStatusCopies = map[string]orderStatusCopy{
	"CONFIRMED":  {title: "تم تأكيد طلبك", label: "تم تأكيد الطلب"},
	"PROCESSING": {title: "بدأ تجهيز الطلب", label: "بدأ تجهيز الطلب"},
	"SHIPPED":    {title: "تم شحن الطلب", label: "تم شحن الطلب"},
	"DELIVERED":  {title: "تم تسليم الطلب", label: "تم تسليم الطلب"},
	"CANCELLED":  {title: "تم إلغاء الطلب", label: "تم إلغاء الطلب"},
}

// parseMarketplaceOrderPayload mirrors parseMarketplaceOrderNotificationPayload.
// total/currency must be JSON strings for CREATED, exactly as in Express, so a
// numeric total is rejected by both implementations.
func parseMarketplaceOrderPayload(raw []byte) (marketplaceOrderPayload, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return marketplaceOrderPayload{}, errors.New("marketplace-order notification payload must be an object")
	}
	str := func(key string) (string, bool) {
		value, ok := fields[key]
		if !ok {
			return "", false
		}
		var out string
		if err := json.Unmarshal(value, &out); err != nil {
			return "", false
		}
		return out, true
	}
	var payload marketplaceOrderPayload
	payload.Event, _ = str("event")
	payload.OrderID, _ = str("orderId")
	payload.BuyerID, _ = str("buyerId")
	payload.SellerID, _ = str("sellerId")
	payload.StoreName, _ = str("storeName")
	payload.Status, _ = str("status")
	if (payload.Event != "CREATED" && payload.Event != "STATUS_CHANGED") ||
		payload.OrderID == "" || payload.BuyerID == "" || payload.SellerID == "" ||
		payload.StoreName == "" || payload.Status == "" {
		return marketplaceOrderPayload{}, errors.New("marketplace-order notification payload is missing required fields")
	}
	if payload.Event == "CREATED" {
		total, totalOK := str("total")
		currency, currencyOK := str("currency")
		if !totalOK || !currencyOK {
			return marketplaceOrderPayload{}, errors.New("marketplace-order creation payload is missing total/currency")
		}
		payload.Total, payload.Currency = total, currency
	}
	if payload.Event == "STATUS_CHANGED" {
		actor, _ := str("actorId")
		if actor == "" {
			return marketplaceOrderPayload{}, errors.New("marketplace-order status payload is missing actorId")
		}
		payload.ActorID = actor
	}
	return payload, nil
}

func marketplaceOrderRecipients(payload marketplaceOrderPayload) []orderRecipient {
	if payload.Event == "CREATED" {
		return []orderRecipient{
			{
				UserID: payload.SellerID, Type: "MARKETPLACE_ORDER_NEW", Title: "طلب شراء جديد",
				Body:  fmt.Sprintf("استلم متجرك طلب شراء جديد بقيمة %s %s", payload.Total, payload.Currency),
				Event: "NEW",
			},
			{
				UserID: payload.BuyerID, Type: "MARKETPLACE_ORDER_UPDATE", Title: "تم استلام طلبك",
				Body:  fmt.Sprintf("استلم متجر \"%s\" طلبك، ويمكنك متابعة حالته من التفاصيل", payload.StoreName),
				Event: "CREATED",
			},
		}
	}
	buyerIsRecipient := payload.ActorID != payload.BuyerID
	recipientID := payload.SellerID
	if buyerIsRecipient {
		recipientID = payload.BuyerID
	}
	text, ok := orderStatusCopies[payload.Status]
	if !ok {
		text = orderStatusCopy{title: "تحديث طلب الشراء", label: "تم تحديث حالة الطلب"}
	}
	var body string
	if buyerIsRecipient {
		body = fmt.Sprintf("%s لدى متجر \"%s\". افتح تفاصيل الطلب لمتابعته.", text.label, payload.StoreName)
	} else {
		body = fmt.Sprintf("%s رقم %s. افتح تفاصيل الطلب لمراجعته.", text.label, payload.OrderID)
	}
	return []orderRecipient{{UserID: recipientID, Type: "MARKETPLACE_ORDER_UPDATE", Title: text.title, Body: body, Event: payload.Status}}
}

const marketplaceOrderInsertSQL = `
	WITH r AS (
		SELECT e."value" ->> 'userId' AS "userId", e."value" ->> 'type' AS "type",
			e."value" ->> 'title' AS "title", e."value" ->> 'body' AS "body",
			e."value" ->> 'event' AS "event", e."ord"
		FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e("value", "ord")
	), eligible AS (
		SELECT r.* FROM r INNER JOIN "users" u ON u."id" = r."userId"
		WHERE COALESCE((u."notificationPreferences" ->> 'storeUpdates') <> 'false', TRUE) = TRUE
	), inserted AS (
		INSERT INTO "notifications" ("id", "idempotencyKey", "userId", "type", "title", "body", "data", "createdAt")
		SELECT 'go_' || md5(random()::text || clock_timestamp()::text || e."userId" || e."ord"::text),
			'outbox:' || $2::text || ':recipient:' || e."userId", e."userId", e."type"::"NotificationType",
			e."title", e."body",
			jsonb_build_object('orderId', $3::text, 'status', $4::text, 'event', e."event"), NOW()
		FROM eligible e
		ORDER BY e."ord"
		ON CONFLICT ("idempotencyKey") DO NOTHING
		RETURNING "id", "userId", "type", "title", "body"
	), dispatch AS (
		INSERT INTO "notification_push_dispatches" ("id", "notificationId", "userId", "payload", "idempotencyKey")
		SELECT 'go_' || md5(random()::text || clock_timestamp()::text || i."id"), i."id", i."userId",
			jsonb_build_object('title', i."title", 'body', i."body", 'url', '/orders/' || $3::text,
				'tag', 'marketplace-order-' || $3::text || '-' || lower($4::text), 'type', i."type"::text),
			'notification-push:' || i."id"
		FROM inserted i
		ON CONFLICT ("idempotencyKey") DO NOTHING
		RETURNING "id"
	)
	SELECT (SELECT COUNT(*) FROM inserted), (SELECT COUNT(*) FROM dispatch)`

func processMarketplaceOrder(ctx context.Context, tx *sql.Tx, event eventRow) error {
	payload, err := parseMarketplaceOrderPayload(event.Payload)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(marketplaceOrderRecipients(payload))
	if err != nil {
		return err
	}
	var inserted, dispatched int64
	if err := tx.QueryRowContext(ctx, marketplaceOrderInsertSQL,
		string(encoded), event.ID, payload.OrderID, payload.Status,
	).Scan(&inserted, &dispatched); err != nil {
		return fmt.Errorf("insert marketplace-order notifications: %w", err)
	}
	// Rows already present from an earlier attempt are skipped by their
	// idempotency keys, so a retry may legitimately insert fewer rows; the
	// durable rows are replayed to Express by the fan-out stage.
	if dispatched > inserted {
		return fmt.Errorf("marketplace-order dispatch count %d exceeds notification count %d", dispatched, inserted)
	}
	return nil
}
