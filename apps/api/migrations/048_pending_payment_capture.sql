-- 048_pending_payment_capture.sql
-- dash-08 (Phase 2 item 2.2): self-serve paid plan capture.
--
-- Expand phase: add 'pending_payment' to subscription_status. The value is
-- only written by code deployed after this migration, so the ADD VALUE is
-- backward-compatible; nothing is retired (no contract phase yet).
--
-- Expand/contract: no CHECK constraints and no index builds in this file;
-- ALTER TYPE ADD VALUE runs inside the runner's transaction (PG 12+ allows
-- ADD VALUE in a transaction as long as the new value is not USED here —
-- the function below therefore compares s.status::text).
ALTER TYPE subscription_status ADD VALUE IF NOT EXISTS 'pending_payment';

-- Widened listing so platform staff can see and verify pending requests.
-- Grants from 033 survive CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION platform_list_subscriptions()
RETURNS TABLE(
  id uuid, tenant_id uuid, plan_id uuid, plan_name text, cycle text, status text,
  current_period_end timestamptz, payment_ref text, cancel_reason text,
  cancelled_at timestamptz, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.tenant_id, s.plan_id, p.name, s.cycle, s.status::text,
         s.current_period_end, s.payment_ref, s.cancel_reason, s.cancelled_at, s.created_at
    FROM subscriptions s
    JOIN plans p ON p.id = s.plan_id
   WHERE s.status::text IN ('active', 'trial', 'dunning', 'pending_payment')
   ORDER BY s.created_at DESC;
$$;
