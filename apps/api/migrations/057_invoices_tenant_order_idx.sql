-- migrate: non-transactional
-- 057_invoices_tenant_order_idx.sql
-- DB-015 (Phase 4 item 4.20): findInvoiceByOrder filters on (tenant_id,
-- order_id) on the COD-delivery, pickup, returns and invoice-PDF paths
-- (typeorm-orders.repository.ts findInvoiceByOrder; shipping.service.ts;
-- returns.service.ts; orders.controller.ts), plus the credit-note/sale-invoice
-- mapping bulk query (`... WHERE tenant_id = $1 AND type = 'sale' AND
-- order_id = ANY($2::uuid[])`). The only tenant-wide invoice index (001) is
-- (tenant_id, created_at DESC), so each call seq-scans the tenant's invoice
-- rows; the 042 composite FK (invoices_tenant_order_fkey) does not index the
-- referencing side. Non-unique is correct: a sale invoice and credit note can
-- share (tenant_id, order_id). RLS tenant scoping aligns with the leading
-- tenant_id column.
CREATE INDEX CONCURRENTLY IF NOT EXISTS invoices_tenant_order_idx
  ON invoices (tenant_id, order_id);
