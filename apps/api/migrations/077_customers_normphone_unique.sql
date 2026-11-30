-- migrate: non-transactional
-- migrate: non-transactional-statement-exempt the DO block merges legacy duplicate rows (data repair) before the CONCURRENTLY index build; the build itself runs outside the transaction because CREATE INDEX CONCURRENTLY forbids one.
-- 077_customers_normphone_unique.sql
-- SYS-DB-003: customer identity was unique on the RAW phone text only
-- (001: UNIQUE (tenant_id, phone)), while 054 added a NON-unique expression
-- index on normalize_pk_phone(phone). Two spellings of one number ('+923001…'
-- vs '03001…') could therefore coexist and both match the counter UPDATEs,
-- double-applying/double-reversing total_orders/total_spent_paisa.
--
-- Backfill-safe order:
--   1. Merge duplicate normalized-phone groups (keep the oldest row, fold the
--      counters onto it, repoint orders.customer_id, delete the twins). This
--      mirrors the /customers/merge semantics so the unique build cannot fail
--      on legacy data.
--   2. Build the unique expression index CONCURRENTLY (lock-light on live
--      databases).
-- The migration is non-transactional because a single file holds the data
-- repair plus the CONCURRENTLY build (047/054 precedent).
DO $$
DECLARE
  r record;
  keep_id uuid;
BEGIN
  FOR r IN
    SELECT tenant_id,
           normalize_pk_phone(phone) AS norm,
           array_agg(id ORDER BY created_at ASC, id ASC) AS ids
      FROM customers
     GROUP BY tenant_id, normalize_pk_phone(phone)
    HAVING count(*) > 1
  LOOP
    keep_id := r.ids[1];
    UPDATE orders
       SET customer_id = keep_id,
           updated_at = now()
     WHERE tenant_id = r.tenant_id
       AND customer_id = ANY(r.ids[2:]);
    UPDATE customers k
       SET total_orders = agg.sum_orders,
           total_spent_paisa = agg.sum_spent,
           last_order_at = agg.max_last,
           updated_at = now()
      FROM (
        SELECT COALESCE(sum(total_orders), 0) AS sum_orders,
               COALESCE(sum(total_spent_paisa), 0) AS sum_spent,
               max(last_order_at) AS max_last
          FROM customers
         WHERE tenant_id = r.tenant_id
           AND id = ANY(r.ids)
      ) agg
     WHERE k.id = keep_id
       AND k.tenant_id = r.tenant_id;
    DELETE FROM customers
     WHERE tenant_id = r.tenant_id
       AND id = ANY(r.ids[2:]);
  END LOOP;
END;
$$;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS customers_tenant_normphone_uniq
  ON customers (tenant_id, (normalize_pk_phone(phone)));
