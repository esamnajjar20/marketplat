package outboxevents

import (
	"strings"
	"testing"
)

func TestParseMarketplaceOrderPayloadRejectsInvalid(t *testing.T) {
	bad := []string{
		`[]`, `null`, `{}`,
		`{"event":"CREATED","orderId":"o","buyerId":"b","sellerId":"s","storeName":"m","status":"PENDING"}`,
		`{"event":"CREATED","orderId":"o","buyerId":"b","sellerId":"s","storeName":"m","status":"PENDING","total":12,"currency":"ILS"}`,
		`{"event":"STATUS_CHANGED","orderId":"o","buyerId":"b","sellerId":"s","storeName":"m","status":"SHIPPED"}`,
		`{"event":"OTHER","orderId":"o","buyerId":"b","sellerId":"s","storeName":"m","status":"X"}`,
	}
	for _, raw := range bad {
		if _, err := parseMarketplaceOrderPayload([]byte(raw)); err == nil {
			t.Errorf("payload %s must be rejected", raw)
		}
	}
}

func TestMarketplaceOrderRecipientsCreated(t *testing.T) {
	payload, err := parseMarketplaceOrderPayload([]byte(`{"event":"CREATED","orderId":"o1","buyerId":"b","sellerId":"s","storeName":"متجر","status":"PENDING","total":"25.00","currency":"ILS"}`))
	if err != nil {
		t.Fatal(err)
	}
	got := marketplaceOrderRecipients(payload)
	if len(got) != 2 || got[0].UserID != "s" || got[0].Type != "MARKETPLACE_ORDER_NEW" || got[0].Event != "NEW" ||
		got[0].Body != "استلم متجرك طلب شراء جديد بقيمة 25.00 ILS" {
		t.Fatalf("seller recipient: %+v", got)
	}
	if got[1].UserID != "b" || got[1].Type != "MARKETPLACE_ORDER_UPDATE" || got[1].Event != "CREATED" ||
		got[1].Body != "استلم متجر \"متجر\" طلبك، ويمكنك متابعة حالته من التفاصيل" {
		t.Fatalf("buyer recipient: %+v", got[1])
	}
}

func TestMarketplaceOrderRecipientsStatusChange(t *testing.T) {
	base := `{"event":"STATUS_CHANGED","orderId":"o1","buyerId":"b","sellerId":"s","storeName":"متجر","status":"%s","actorId":"%s"}`
	build := func(status, actor string) []orderRecipient {
		raw := strings.Replace(base, "%s", status, 1)
		raw = strings.Replace(raw, "%s", actor, 1)
		payload, err := parseMarketplaceOrderPayload([]byte(raw))
		if err != nil {
			t.Fatal(err)
		}
		return marketplaceOrderRecipients(payload)
	}

	byseller := build("SHIPPED", "s")
	if len(byseller) != 1 || byseller[0].UserID != "b" || byseller[0].Title != "تم شحن الطلب" ||
		byseller[0].Body != "تم شحن الطلب لدى متجر \"متجر\". افتح تفاصيل الطلب لمتابعته." || byseller[0].Event != "SHIPPED" {
		t.Fatalf("seller-initiated change: %+v", byseller)
	}
	bybuyer := build("CANCELLED", "b")
	if len(bybuyer) != 1 || bybuyer[0].UserID != "s" ||
		bybuyer[0].Body != "تم إلغاء الطلب رقم o1. افتح تفاصيل الطلب لمراجعته." {
		t.Fatalf("buyer-initiated change: %+v", bybuyer)
	}
	unknown := build("RETURNED", "s")
	if unknown[0].Title != "تحديث طلب الشراء" ||
		unknown[0].Body != "تم تحديث حالة الطلب لدى متجر \"متجر\". افتح تفاصيل الطلب لمتابعته." {
		t.Fatalf("unknown status copy: %+v", unknown)
	}
}
