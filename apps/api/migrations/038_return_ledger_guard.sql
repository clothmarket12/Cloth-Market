-- 038_return_ledger_guard.sql
-- DB-008 (Phase 1 item 1.4): single writer for the return ledger
-- (order_item_returns) + order_items.returned_qty, and real bound
-- enforcement (trigger) where the data is stored.
--
-- 1. apply_order_item_return(p_item, p_tenant, p_qty) is the ONE writer for
--    both tables: it validates the bound BEFORE writing, so a first INSERT
--    cannot exceed the sold qty (the old WHERE-guard on the upsert update
--    branch could not prevent that), raises 'QTY_EXCEEDS' instead of
--    silently doing nothing, and mirrors the new ledger value onto
--    order_items.returned_qty so the two sources cannot diverge.
-- 2. A BEFORE INSERT OR UPDATE trigger enforces returned_qty <=
--    order_items.qty for every writer, including markItemsRestored and any
--    future direct SQL.

CREATE OR REPLACE FUNCTION apply_order_item_return(
  p_item uuid,
  p_tenant uuid,
  p_qty integer
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sold integer;
  v_returned integer;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'QTY_EXCEEDS' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.tenant_id', p_tenant::text, true);

  -- Serialise concurrent return/void flows on the same item row.
  SELECT qty INTO v_sold
    FROM order_items
   WHERE id = p_item AND tenant_id = p_tenant
   FOR UPDATE;
  IF v_sold IS NULL THEN
    RAISE EXCEPTION 'LINE_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  SELECT returned_qty INTO v_returned
    FROM order_item_returns
   WHERE order_item_id = p_item;

  -- Bound check covers BOTH branches: first INSERT and incremental UPDATE.
  IF COALESCE(v_returned, 0) + p_qty > v_sold THEN
    RAISE EXCEPTION 'QTY_EXCEEDS' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty, updated_at)
  VALUES (p_item, p_tenant, COALESCE(v_returned, 0) + p_qty, now())
  ON CONFLICT (order_item_id)
  DO UPDATE SET returned_qty = order_item_returns.returned_qty + EXCLUDED.returned_qty,
                updated_at = now()
  RETURNING returned_qty INTO v_returned;

  UPDATE order_items
     SET returned_qty = v_returned
   WHERE id = p_item AND tenant_id = p_tenant;

  RETURN v_returned;
END;
$$;

REVOKE ALL ON FUNCTION apply_order_item_return(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION apply_order_item_return(uuid, uuid, integer) TO clothmarket;

CREATE OR REPLACE FUNCTION enforce_order_item_returns_bound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sold integer;
BEGIN
  SELECT qty INTO v_sold FROM order_items WHERE id = NEW.order_item_id;
  IF v_sold IS NULL OR NEW.returned_qty > v_sold THEN
    RAISE EXCEPTION 'QTY_EXCEEDS' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION enforce_order_item_returns_bound() FROM PUBLIC;

DROP TRIGGER IF EXISTS order_item_returns_bound_trg ON order_item_returns;
CREATE TRIGGER order_item_returns_bound_trg
  BEFORE INSERT OR UPDATE ON order_item_returns
  FOR EACH ROW
  EXECUTE FUNCTION enforce_order_item_returns_bound();
