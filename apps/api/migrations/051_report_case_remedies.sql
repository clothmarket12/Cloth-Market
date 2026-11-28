-- 051_report_case_remedies.sql
-- adm-16 (Phase 2 item 2.10): dispute case detail + remedies + moderation +
-- bulk actions. FR-ADM-005/006 completeness.
--
-- Additive only (expand/contract compliant): three nullable columns, three
-- SECURITY DEFINER helpers, and narrow EXECUTE grants. Safe to re-run.

ALTER TABLE reports ADD COLUMN IF NOT EXISTS outcome text;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS remedy_paisa bigint;
-- adm-16: anonymous/guest reporters (reporter_user_id IS NULL) previously had
-- no display identity; capture the phone the caller verified at report time.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reporter_phone text;

-- Case-detail target payload for one report: full order (timeline/payments/
-- items/invoices/credit notes/shop) for disputes, product or shop detail for
-- content reports. RLS-protected tables are read with definer privileges.
CREATE OR REPLACE FUNCTION platform_report_target(p_report_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_report reports%ROWTYPE;
BEGIN
  SELECT * INTO v_report FROM reports WHERE id = p_report_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPORT_NOT_FOUND';
  END IF;

  IF v_report.kind = 'dispute' AND v_report.target_type = 'order' THEN
    RETURN jsonb_build_object(
      'targetType', 'order',
      'order', (
        SELECT to_jsonb(o) FROM (
          SELECT o.id::text AS id, o.tenant_id::text AS "tenantId", o.number,
                 o.status::text AS status, o.source::text AS source,
                 o.subtotal_paisa AS "subtotalPaisa", o.discount_paisa AS "discountPaisa",
                 o.tax_paisa AS "taxPaisa", o.shipping_paisa AS "shippingPaisa",
                 o.total_paisa AS "totalPaisa", o.paid_paisa AS "paidPaisa",
                 o.cod_flag AS "codFlag", o.tracking_no AS "trackingNo",
                 o.timeline, o.customer_snapshot AS "customerSnapshot",
                 COALESCE(o.loyalty_redeemed_paisa, 0) AS "loyaltyRedeemedPaisa",
                 o.created_at AS "createdAt",
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                         'id', oi.id::text, 'variantId', oi.variant_id::text, 'name', oi.name_snapshot,
                         'sku', oi.sku_snapshot, 'qty', oi.qty, 'unitPricePaisa', oi.unit_price_paisa,
                         'discountPaisa', oi.discount_paisa, 'taxPaisa', oi.tax_paisa,
                         'status', oi.status::text) ORDER BY oi.created_at), '[]'::jsonb)
                    FROM order_items oi WHERE oi.order_id = o.id) AS items,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                         'id', p.id::text, 'method', p.method::text, 'amountPaisa', p.amount_paisa,
                         'status', p.status::text, 'gatewayRef', p.gateway_ref, 'capturedAt', p.captured_at,
                         'refunds', COALESCE(p.refunds, '[]'::jsonb)) ORDER BY p.created_at), '[]'::jsonb)
                    FROM payments p WHERE p.order_id = o.id) AS payments,
                 (SELECT to_jsonb(s) FROM (
                     SELECT i.number, i.total_paisa AS "totalPaisa", i.voided
                       FROM invoices i WHERE i.order_id = o.id AND i.type = 'sale'
                      ORDER BY i.created_at LIMIT 1) s) AS "saleInvoice",
                 (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c."createdAt"), '[]'::jsonb) FROM (
                     SELECT i.number, i.total_paisa AS "amountPaisa", i.created_at AS "createdAt"
                       FROM invoices i WHERE i.order_id = o.id AND i.type = 'credit') c) AS "creditNotes",
                 (SELECT to_jsonb(sh) FROM (
                     SELECT t.id::text AS id, t.slug, t.name
                       FROM tenants t WHERE t.id = o.tenant_id) sh) AS shop
            FROM orders o
           WHERE o.tenant_id = v_report.tenant_id AND o.number = v_report.target_id
        ) o
      )
    );
  END IF;

  IF v_report.kind = 'content' AND v_report.target_type = 'product' THEN
    RETURN jsonb_build_object(
      'targetType', 'product',
      'product', (
        SELECT to_jsonb(p) FROM (
          SELECT p.id::text AS id, p.name, p.status::text AS status, p.brand, p.images,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object('sku', v.sku, 'pricePaisa', v.price_paisa, 'stock', v.stock)), '[]'::jsonb)
                    FROM variants v WHERE v.product_id = p.id) AS variants,
                 (SELECT to_jsonb(sh) FROM (
                     SELECT t.id::text AS id, t.slug, t.name, t.status::text AS status,
                            NULLIF(t.settings->>'suspended_reason', '') AS "suspendedReason"
                       FROM tenants t WHERE t.id = p.tenant_id) sh) AS shop
            FROM products p
           WHERE p.id = v_report.target_id::uuid AND p.tenant_id = v_report.tenant_id
        ) p
      )
    );
  END IF;

  IF v_report.kind = 'content' AND v_report.target_type = 'shop' THEN
    RETURN jsonb_build_object(
      'targetType', 'shop',
      'shop', (
        SELECT to_jsonb(s) FROM (
          SELECT t.id::text AS id, t.slug, t.name, t.status::text AS status,
                 NULLIF(t.settings->>'suspended_reason', '') AS "suspendedReason"
            FROM tenants t WHERE t.id = v_report.tenant_id) s
      )
    );
  END IF;

  RETURN jsonb_build_object('targetType', v_report.target_type);
END $$;
REVOKE ALL ON FUNCTION platform_report_target(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_report_target(uuid) TO clothmarket;

-- Single moderation action: approve (dismiss) / remove (archive product or
-- suspend shop) / ban (remove + suspend shop + block the shop owner account).
-- Resolves the report in the same statement so the two can never drift.
CREATE OR REPLACE FUNCTION platform_moderate_target(p_report_id uuid, p_action text, p_actor uuid, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_report reports%ROWTYPE;
  v_owner uuid;
  v_note text := COALESCE(NULLIF(btrim(p_note), ''), NULL);
BEGIN
  IF p_action NOT IN ('approve', 'remove', 'ban') THEN
    RAISE EXCEPTION 'INVALID_MODERATION_ACTION';
  END IF;
  SELECT * INTO v_report FROM reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPORT_NOT_FOUND';
  END IF;
  IF v_report.status <> 'open' THEN
    RAISE EXCEPTION 'ALREADY_RESOLVED';
  END IF;
  IF v_report.kind <> 'content' THEN
    RAISE EXCEPTION 'NOT_CONTENT_REPORT';
  END IF;

  IF p_action = 'approve' THEN
    UPDATE reports
       SET status = 'dismissed', outcome = 'approved',
           resolution = COALESCE(v_note, 'Approved — content is compliant'),
           resolved_by = p_actor, resolved_at = now()
     WHERE id = p_report_id;
    RETURN jsonb_build_object('id', p_report_id::text, 'action', 'approve', 'outcome', 'approved',
           'tenantId', v_report.tenant_id::text, 'targetType', v_report.target_type,
           'targetId', v_report.target_id, 'blockedOwner', NULL::uuid);
  END IF;

  IF v_report.target_type = 'product' THEN
    UPDATE products SET status = 'archived', updated_at = now()
     WHERE id = v_report.target_id::uuid AND tenant_id = v_report.tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND';
    END IF;
    IF p_action = 'ban' THEN
      PERFORM admin_set_shop_status(v_report.tenant_id, 'suspended',
               COALESCE(v_note, 'Banned: reported product content'));
    END IF;
  ELSIF v_report.target_type = 'shop' THEN
    PERFORM admin_set_shop_status(v_report.tenant_id, 'suspended',
             COALESCE(v_note, 'Removed: reported shop content'));
  ELSE
    RAISE EXCEPTION 'TARGET_NOT_FOUND';
  END IF;

  -- adm-16 review fix: ban blocks the owner for BOTH target types.
  IF p_action = 'ban' THEN
    SELECT ra.user_id INTO v_owner
      FROM role_assignments ra
     WHERE ra.tenant_id = v_report.tenant_id AND ra.role = 'owner'
     ORDER BY ra.created_at
     LIMIT 1;
    IF v_owner IS NOT NULL THEN
      UPDATE users SET status = 'blocked', updated_at = now()
       WHERE id = v_owner AND status = 'active';
    END IF;
  END IF;

  UPDATE reports
     SET status = 'resolved', outcome = p_action,
         resolution = COALESCE(v_note, 'Moderation ' || p_action),
         resolved_by = p_actor, resolved_at = now()
   WHERE id = p_report_id;
  RETURN jsonb_build_object('id', p_report_id::text, 'action', p_action, 'outcome', p_action,
         'tenantId', v_report.tenant_id::text, 'targetType', v_report.target_type,
         'targetId', v_report.target_id, 'blockedOwner', v_owner);
END $$;
REVOKE ALL ON FUNCTION platform_moderate_target(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_moderate_target(uuid, text, uuid, text) TO clothmarket;

-- Bulk actions on both queues. resolve/dismiss flip status (any kind);
-- approve/remove/ban delegate to platform_moderate_target per row so every
-- remedy keeps its own audit trail. Per-row errors are reported, not raised.
CREATE OR REPLACE FUNCTION platform_reports_bulk(p_ids uuid[], p_action text, p_resolution text, p_actor uuid)
RETURNS TABLE(id uuid, ok boolean, code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_status report_status;
  v_outcome text;
  v_note text := NULLIF(btrim(p_resolution), '');
BEGIN
  IF p_action NOT IN ('resolve', 'dismiss', 'approve', 'remove', 'ban') THEN
    RAISE EXCEPTION 'INVALID_BULK_ACTION';
  END IF;
  IF p_ids IS NULL OR array_length(p_ids, 1) IS NULL OR array_length(p_ids, 1) > 100 THEN
    RAISE EXCEPTION 'BULK_LIMIT_EXCEEDED';
  END IF;

  IF p_action IN ('remove', 'ban', 'approve') THEN
    FOREACH v_id IN ARRAY p_ids LOOP
      BEGIN
        PERFORM platform_moderate_target(v_id, p_action, p_actor, v_note);
        id := v_id; ok := true; code := 'ok';
        RETURN NEXT;
      EXCEPTION WHEN OTHERS THEN
        id := v_id; ok := false;
        code := CASE
          WHEN SQLERRM LIKE '%REPORT_NOT_FOUND%' THEN 'REPORT_NOT_FOUND'
          WHEN SQLERRM LIKE '%ALREADY_RESOLVED%' THEN 'ALREADY_RESOLVED'
          WHEN SQLERRM LIKE '%NOT_CONTENT_REPORT%' THEN 'NOT_CONTENT_REPORT'
          WHEN SQLERRM LIKE '%TARGET_NOT_FOUND%' THEN 'TARGET_NOT_FOUND'
          ELSE 'MODERATION_FAILED'
        END;
        RETURN NEXT;
      END;
    END LOOP;
    RETURN;
  END IF;

  v_status := CASE p_action WHEN 'resolve' THEN 'resolved'::report_status ELSE 'dismissed'::report_status END;
  v_outcome := v_status::text;
  FOREACH v_id IN ARRAY p_ids LOOP
    UPDATE reports
       SET status = v_status, outcome = v_outcome,
           resolution = COALESCE(v_note, resolution),
           resolved_by = p_actor, resolved_at = now()
     WHERE reports.id = v_id AND status = 'open';
    IF FOUND THEN
      id := v_id; ok := true; code := 'ok';
    ELSE
      id := v_id; ok := false;
      code := CASE WHEN EXISTS (SELECT 1 FROM reports r WHERE r.id = v_id)
                   THEN 'ALREADY_RESOLVED' ELSE 'REPORT_NOT_FOUND' END;
    END IF;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION platform_reports_bulk(uuid[], text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_reports_bulk(uuid[], text, text, uuid) TO clothmarket;
