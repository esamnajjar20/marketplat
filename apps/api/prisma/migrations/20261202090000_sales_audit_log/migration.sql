-- Append-only audit ledger for the sales book (payments, installments, sales, customers).
CREATE TABLE "sales_audit_log" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "saleId" TEXT,
    "customerId" TEXT,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_audit_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sales_audit_log_sellerId_createdAt_idx" ON "sales_audit_log"("sellerId", "createdAt");
CREATE INDEX "sales_audit_log_saleId_createdAt_idx" ON "sales_audit_log"("saleId", "createdAt");
CREATE INDEX "sales_audit_log_customerId_createdAt_idx" ON "sales_audit_log"("customerId", "createdAt");

-- Tamper protection: history can be appended to, never rewritten or erased.
CREATE OR REPLACE FUNCTION sales_audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'sales_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sales_audit_log_no_update_delete
BEFORE UPDATE OR DELETE ON "sales_audit_log"
FOR EACH ROW EXECUTE FUNCTION sales_audit_log_immutable();
