-- Synthetic data for the disposable classifieds_e2e_loadtest database only.
-- Run after apps/api/src/scripts/seedE2E.ts. All identifiers are namespaced
-- with loadtest- so reruns are safe and never touch user/production datasets.

-- Grow the public browse/search workload beyond a single fixture row.
INSERT INTO "ads" (
  "id", "title", "description", "price", "images", "city", "condition",
  "isNegotiable", "status", "views", "isFeatured", "isPinned", "riskScore",
  "flaggedForReview", "createdAt", "updatedAt", "userId", "categoryId",
  "sellerProfileId", "storeId", "offlineOperationId"
)
SELECT
  'loadtest-ad-' || lpad(g::text, 5, '0'),
  'سيارة للبيع للاختبار في غزة رقم ' || g,
  'سيارة للبيع للاختبار في غزة؛ إعلان اصطناعي لقياس البحث والتصفح محليًا فقط.',
  (100 + (g % 900))::numeric,
  ARRAY['https://res.cloudinary.com/demo/image/upload/sample.jpg']::text[],
  CASE WHEN g % 3 = 0 THEN 'غزة' WHEN g % 3 = 1 THEN 'نابلس' ELSE 'خانيونس' END,
  'USED'::"AdCondition",
  false,
  'ACTIVE'::"AdStatus",
  g % 1000,
  (g % 20 = 0),
  false,
  0,
  false,
  now() - ((g % 55) || ' days')::interval,
  now(),
  'e2e-seller-user',
  (SELECT id FROM "categories" WHERE slug = 'e2e-cars' LIMIT 1),
  (SELECT id FROM "seller_profiles" WHERE "userId" = 'e2e-seller-user' LIMIT 1),
  'e2e-store-details',
  'loadtest-ad-op-' || g
FROM generate_series(1, 300) AS g
ON CONFLICT DO NOTHING;

INSERT INTO "products" (
  "id", "storeId", "categoryId", "name", "description", "images", "price",
  "availability", "stockQuantity", "status", "views", "offlineOperationId",
  "createdAt", "updatedAt"
)
SELECT
  'loadtest-product-' || lpad(g::text, 5, '0'),
  'e2e-store-details',
  (SELECT id FROM "product_categories" WHERE slug = 'e2e-products' LIMIT 1),
  'Load test product ' || g,
  'Synthetic product used only by the local dual-backend performance workflow.',
  ARRAY['https://res.cloudinary.com/demo/image/upload/sample.jpg']::text[],
  (10 + (g % 400))::numeric,
  'IN_STOCK'::"ProductAvailability",
  20 + (g % 100),
  'ACTIVE'::"ProductStatus",
  g % 500,
  'loadtest-product-op-' || g,
  now() - ((g % 55) || ' days')::interval,
  now()
FROM generate_series(1, 250) AS g
ON CONFLICT DO NOTHING;

INSERT INTO "service_listings" (
  "id", "providerId", "categoryId", "serviceTypeId", "title", "description",
  "images", "pricingType", "serviceLocation", "status", "views",
  "offlineOperationId", "createdAt", "updatedAt"
)
SELECT
  'loadtest-service-' || lpad(g::text, 5, '0'),
  (SELECT spd.id
   FROM "service_provider_details" spd
   JOIN "seller_profiles" seller ON seller.id = spd."sellerProfileId"
   WHERE seller."userId" = 'e2e-seller-user'
   LIMIT 1),
  (SELECT id FROM "service_categories" WHERE slug = 'e2e-service-category' LIMIT 1),
  (SELECT id FROM "service_types" WHERE slug = 'e2e-general-service' LIMIT 1),
  'Load test service ' || g,
  'Synthetic service listing used only by the local dual-backend performance workflow.',
  ARRAY['https://res.cloudinary.com/demo/image/upload/sample.jpg']::text[],
  'NEGOTIABLE'::"ServicePricingType",
  'AT_PROVIDER'::"ServiceLocationType",
  'ACTIVE'::"ServiceListingStatus",
  g % 300,
  'loadtest-service-op-' || g,
  now() - ((g % 55) || ' days')::interval,
  now()
FROM generate_series(1, 150) AS g
WHERE EXISTS (
  SELECT 1 FROM "service_provider_details" spd
  JOIN "seller_profiles" seller ON seller.id = spd."sellerProfileId"
  WHERE seller."userId" = 'e2e-seller-user'
)
ON CONFLICT DO NOTHING;

-- Give Go's read-only analytics aggregation enough raw events to execute real
-- indexed range/group-by work instead of scanning an empty table.
INSERT INTO "analytics_events" (
  "id", "event", "userId", "sessionId", "metadata", "path", "createdAt"
)
SELECT
  'loadtest-analytics-' || lpad(g::text, 6, '0'),
  (ARRAY[
    'PAGE_VIEW', 'AD_VIEW', 'SEARCH', 'CATEGORY_BROWSE', 'CONTACT_CLICK',
    'SIGNUP_STARTED', 'SIGNUP_COMPLETED', 'PRODUCT_VIEW', 'SERVICE_VIEW'
  ]::"AnalyticsEventType[]")[((g - 1) % 9) + 1],
  CASE WHEN g % 4 = 0 THEN NULL ELSE 'e2e-buyer-user' END,
  'loadtest-session-' || ((g - 1) % 2500),
  CASE WHEN g % 9 = 4 THEN jsonb_build_object('categoryId', 'e2e-cars') ELSE '{}'::jsonb END,
  CASE WHEN g % 3 = 0 THEN '/api/v1/ads' WHEN g % 3 = 1 THEN '/api/v1/home' ELSE '/api/v1/products' END,
  now() - ((g % 30) || ' days')::interval
FROM generate_series(1, 30000) AS g
ON CONFLICT DO NOTHING;

-- Seed enough seller sales and line items for the Go SQL aggregate to exercise
-- its CTEs, date filters, grouping and product roll-up. This is synthetic data
-- in the disposable database; no business records are changed elsewhere.
INSERT INTO "sale_records" (
  "id", "sellerId", "storeId", "entityType", "entityTitle", "quantity",
  "unitPrice", "totalPrice", "currency", "buyerName", "paymentStatus",
  "paidAmount", "dueAmount", "refundedAmount", "soldAt", "createdAt",
  "updatedAt", "offlineOperationId"
)
SELECT
  'loadtest-sale-' || lpad(g::text, 5, '0'),
  'e2e-seller-user',
  'e2e-store-details',
  'PRODUCT'::"SaleEntityType",
  'Load test sale product ' || g,
  1,
  (20 + (g % 180))::numeric,
  (20 + (g % 180))::numeric,
  'ILS',
  'Load test buyer ' || g,
  'PAID'::"SalePaymentStatus",
  (20 + (g % 180))::numeric,
  0,
  0,
  now() - ((g % 30) || ' days')::interval,
  now() - ((g % 30) || ' days')::interval,
  now(),
  'loadtest-sale-op-' || g
FROM generate_series(1, 1200) AS g
ON CONFLICT DO NOTHING;

INSERT INTO "sale_items" (
  "id", "saleId", "productId", "entityType", "entityId", "title",
  "quantity", "unitPrice", "lineTotal", "returnedQuantity", "createdAt", "updatedAt"
)
SELECT
  'loadtest-sale-item-' || lpad(g::text, 5, '0'),
  'loadtest-sale-' || lpad(g::text, 5, '0'),
  'e2e-seeded-product',
  'PRODUCT'::"SaleEntityType",
  'e2e-seeded-product',
  'Load test sale product ' || g,
  1,
  (20 + (g % 180))::numeric,
  (20 + (g % 180))::numeric,
  0,
  now() - ((g % 30) || ' days')::interval,
  now()
FROM generate_series(1, 1200) AS g
ON CONFLICT DO NOTHING;
