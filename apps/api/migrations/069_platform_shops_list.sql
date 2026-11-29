-- migrate: non-transactional
-- 069_platform_shops_list.sql
-- adm-09 (Phase 6 item 6.50): server-side search/filter + newest-first keyset
-- pagination for the platform shops list (FR-ADM-001).
--
-- (a) Supporting indexes: the list pages by (created_at DESC, id DESC); the
--     status tabs need a per-status ordered scan excluding soft-deletes.
-- (b) SECURITY DEFINER readers (031/050 pattern): tenants is readable by the
--     app role but subscriptions is RLS fail-closed (033), so the latest
--     subscription row must be resolved inside the definer function.
--
-- dash-08 "latest effective-or-pending": the newest subscription row wins. The
-- old JS `subs.find(tenantId)` pick was nondeterministic for shops holding a
-- pending + active row; the DISTINCT ON below makes the ordered choice
-- explicit. MRR follows F-070 (approved shop + active latest sub; yearly/12).
--
-- Non-transactional per the 047 precedent (one file holds CONCURRENTLY index
-- builds plus function creates; the runner splits it into statements).

CREATE INDEX CONCURRENTLY IF NOT EXISTS tenants_created_id_idx
  ON tenants (created_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS tenants_status_created_idx
  ON tenants (status, created_at DESC)
  WHERE deleted_at IS NULL;

-- Latest subscription per tenant (dash-08): newest created_at, id tiebreaker.
-- Reused shape in the list/count/kpi readers below.
CREATE OR REPLACE FUNCTION platform_list_shops(
  p_q text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_plan text DEFAULT NULL,
  p_include_deleted boolean DEFAULT false,
  p_limit int DEFAULT 25,
  p_cursor_created timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  slug varchar,
  name text,
  city text,
  status text,
  suspended_reason text,
  created_at timestamptz,
  plan_id uuid,
  plan_name text,
  subscription_cycle text,
  subscription_status text,
  subscription_period_end timestamptz,
  mrr_paisa bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH latest AS (
    SELECT DISTINCT ON (s.tenant_id)
           s.tenant_id, s.plan_id, s.cycle, s.status, s.current_period_end
      FROM subscriptions s
     ORDER BY s.tenant_id, s.created_at DESC, s.id DESC
  )
  SELECT t.id,
         t.slug,
         t.name,
         NULLIF(t.settings->>'city', '') AS city,
         t.status::text AS status,
         NULLIF(t.settings->>'suspended_reason', '') AS suspended_reason,
         t.created_at,
         l.plan_id,
         COALESCE(p.name, 'None') AS plan_name,
         l.cycle AS subscription_cycle,
         l.status::text AS subscription_status,
         l.current_period_end AS subscription_period_end,
         CASE
           WHEN t.status = 'approved' AND l.status::text = 'active' AND p.id IS NOT NULL
             THEN CASE WHEN l.cycle = 'yearly'
                       THEN round(p.yearly_price_paisa::numeric / 12)::bigint
                       ELSE p.monthly_price_paisa END
           ELSE 0::bigint
         END AS mrr_paisa
    FROM tenants t
    LEFT JOIN latest l ON l.tenant_id = t.id
    LEFT JOIN plans p ON p.id = l.plan_id
   WHERE (p_include_deleted OR t.deleted_at IS NULL)
     AND (p_status IS NULL OR t.status::text = p_status)
     AND (
       p_q IS NULL
       OR position(lower(p_q) in lower(t.name)) > 0
       OR position(lower(p_q) in lower(t.slug)) > 0
       OR position(lower(p_q) in lower(COALESCE(t.settings->>'city', ''))) > 0
     )
     AND (
       p_plan IS NULL
       OR p.name = p_plan
       OR l.plan_id::text = p_plan
     )
     AND (
       p_cursor_created IS NULL
       OR (t.created_at, t.id) < (p_cursor_created, p_cursor_id)
     )
   ORDER BY t.created_at DESC, t.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 101);
$$;
REVOKE ALL ON FUNCTION platform_list_shops(text, text, text, boolean, int, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_shops(text, text, text, boolean, int, timestamptz, uuid) TO clothmarket;

-- Same predicate set as platform_list_shops (cursor excluded) for meta.total.
CREATE OR REPLACE FUNCTION platform_shops_count(
  p_q text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_plan text DEFAULT NULL,
  p_include_deleted boolean DEFAULT false
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH latest AS (
    SELECT DISTINCT ON (s.tenant_id) s.tenant_id, s.plan_id
      FROM subscriptions s
     ORDER BY s.tenant_id, s.created_at DESC, s.id DESC
  )
  SELECT count(*)::bigint
    FROM tenants t
    LEFT JOIN latest l ON l.tenant_id = t.id
    LEFT JOIN plans p ON p.id = l.plan_id
   WHERE (p_include_deleted OR t.deleted_at IS NULL)
     AND (p_status IS NULL OR t.status::text = p_status)
     AND (
       p_q IS NULL
       OR position(lower(p_q) in lower(t.name)) > 0
       OR position(lower(p_q) in lower(t.slug)) > 0
       OR position(lower(p_q) in lower(COALESCE(t.settings->>'city', ''))) > 0
     )
     AND (
       p_plan IS NULL
       OR p.name = p_plan
       OR l.plan_id::text = p_plan
     );
$$;
REVOKE ALL ON FUNCTION platform_shops_count(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_shops_count(text, text, text, boolean) TO clothmarket;

-- Single SQL aggregate for GET /admin/kpis (replaces two full-table reads per
-- call). Counts include soft-deleted shops; active subscriptions / MRR use the
-- latest-subscription rule above (F-070).
CREATE OR REPLACE FUNCTION platform_shop_kpis()
RETURNS TABLE(
  total_shops bigint,
  approved_shops bigint,
  pending_shops bigint,
  suspended_shops bigint,
  deleted_shops bigint,
  active_subscriptions bigint,
  mrr_paisa bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH latest AS (
    SELECT DISTINCT ON (s.tenant_id)
           s.tenant_id, s.plan_id, s.cycle, s.status
      FROM subscriptions s
     ORDER BY s.tenant_id, s.created_at DESC, s.id DESC
  )
  SELECT count(*)::bigint AS total_shops,
         count(*) FILTER (WHERE t.status = 'approved')::bigint AS approved_shops,
         count(*) FILTER (WHERE t.status = 'pending')::bigint AS pending_shops,
         count(*) FILTER (WHERE t.status = 'suspended')::bigint AS suspended_shops,
         count(*) FILTER (WHERE t.status = 'deleted')::bigint AS deleted_shops,
         count(*) FILTER (WHERE l.status::text = 'active')::bigint AS active_subscriptions,
         COALESCE(sum(
           CASE
             WHEN t.status = 'approved' AND l.status::text = 'active' AND p.id IS NOT NULL
               THEN CASE WHEN l.cycle = 'yearly'
                         THEN round(p.yearly_price_paisa::numeric / 12)::bigint
                         ELSE p.monthly_price_paisa END
             ELSE 0::bigint
           END
         ), 0)::bigint AS mrr_paisa
    FROM tenants t
    LEFT JOIN latest l ON l.tenant_id = t.id
    LEFT JOIN plans p ON p.id = l.plan_id;
$$;
REVOKE ALL ON FUNCTION platform_shop_kpis() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_shop_kpis() TO clothmarket;
