-- SYS4-XSYS-001: persist the sale-invoice composition (subtotal/discount/
-- shipping) so the printed PDF reconciles to the grand total
-- (items + tax + shipping - discount = TOTAL). Nullable: legacy rows render
-- without the new lines exactly as before (no backfill required).
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS subtotal_paisa bigint,
  ADD COLUMN IF NOT EXISTS discount_paisa bigint,
  ADD COLUMN IF NOT EXISTS shipping_paisa bigint;
