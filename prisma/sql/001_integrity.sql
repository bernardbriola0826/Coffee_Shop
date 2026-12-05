-- Safe to run on every deploy (idempotent). Invariants Prisma cannot express; the DB enforces them
-- even if application code is wrong.

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_stock_nonneg;
ALTER TABLE products ADD CONSTRAINT products_stock_nonneg CHECK ("stockQty" >= 0);
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_price_nonneg;
ALTER TABLE products ADD CONSTRAINT products_price_nonneg CHECK ("priceCents" >= 0);
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_amounts_nonneg;
ALTER TABLE orders ADD CONSTRAINT orders_amounts_nonneg CHECK
  ("subtotalCents" >= 0 AND "discountCents" >= 0 AND "taxCents" >= 0 AND "totalCents" >= 0);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_amount_pos;
ALTER TABLE payments ADD CONSTRAINT payments_amount_pos CHECK ("amountCents" > 0);

-- At most one OPEN shift per register.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift_per_register ON shifts ("registerId") WHERE status = 'OPEN';

-- Audit log is append-only at the database level.
CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_no_update_delete ON audit_logs;
CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();
