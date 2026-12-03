-- ClothHub accounting integrity overlay v1.2.
-- Apply after 004 semantic constraints and 005 transaction-local RLS on a disposable PostgreSQL database.
-- One-time overlay for a fresh reference schema; do not re-run after successful application.
-- Finance executor is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, does not own finance tables,
-- and receives only the columns needed by the narrow SECURITY DEFINER posting boundary.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='clothhub_finance_executor') THEN
    EXECUTE 'CREATE ROLE clothhub_finance_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS';
  END IF;
END $$;
ALTER ROLE clothhub_finance_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

-- PostgreSQL requires CREATE on the containing schema when transferring function ownership.
-- This temporary grant is removed after ownership is transferred below.
GRANT USAGE ON SCHEMA public TO clothhub_app, clothhub_test_app;
REVOKE CREATE ON SCHEMA public FROM clothhub_app, clothhub_test_app;
GRANT USAGE, CREATE ON SCHEMA public TO clothhub_finance_executor;
GRANT SELECT ON journals, journal_lines, fiscal_periods TO clothhub_finance_executor;
GRANT UPDATE (status, posted_at) ON journals TO clothhub_finance_executor;
-- SELECT ... FOR UPDATE on the fiscal period requires UPDATE privilege on at least one column.
-- The definer role can lock the status column but no application path updates it through this grant.
GRANT UPDATE (status) ON fiscal_periods TO clothhub_finance_executor;

-- Remove broad runtime/test update rights to journal headers, then grant only draft-editable columns.
REVOKE UPDATE ON journals FROM clothhub_app, clothhub_test_app, PUBLIC;
GRANT SELECT, INSERT ON journals TO clothhub_app;
REVOKE DELETE, TRUNCATE ON journals FROM clothhub_app, clothhub_test_app, PUBLIC;
GRANT UPDATE (journal_no, source_type, source_id, fiscal_period_id, legal_entity_id, idempotency_key)
  ON journals TO clothhub_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON journal_lines TO clothhub_app;
GRANT SELECT ON journals, journal_lines, fiscal_periods TO clothhub_test_app;
REVOKE UPDATE ON journals FROM clothhub_test_app;

CREATE OR REPLACE FUNCTION public.clothhub_guard_journal_status()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'Journals must be created in draft state' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;

  -- Posted journals are immutable, including deletion. Reversals must be separate
  -- equal-and-opposite journals; no in-place posted -> reversed transition exists.
  IF OLD.status IN ('posted','reversed') THEN
    RAISE EXCEPTION 'Posted/reversed journal headers are immutable; create a separate reversal journal'
      USING ERRCODE='55000';
  END IF;

  IF TG_OP='DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.status NOT IN ('draft','posted') THEN
    RAISE EXCEPTION 'Illegal journal state transition from draft' USING ERRCODE='55000';
  END IF;
  IF NEW.status='posted' AND current_user <> 'clothhub_finance_executor' THEN
    RAISE EXCEPTION 'Use clothhub_post_journal() to post a journal' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_journal_status ON journals;
CREATE TRIGGER trg_guard_journal_status BEFORE INSERT OR UPDATE OR DELETE ON journals
FOR EACH ROW EXECUTE FUNCTION public.clothhub_guard_journal_status();

CREATE OR REPLACE FUNCTION public.clothhub_guard_journal_line_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_status text; v_tenant uuid; v_journal uuid;
BEGIN
  IF TG_OP='INSERT' THEN
    v_tenant := NEW.tenant_id;
    v_journal := NEW.journal_id;
  ELSIF TG_OP='DELETE' THEN
    v_tenant := OLD.tenant_id;
    v_journal := OLD.journal_id;
  ELSE
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.journal_id IS DISTINCT FROM OLD.journal_id THEN
      RAISE EXCEPTION 'A journal line cannot be moved to another tenant or journal' USING ERRCODE='55000';
    END IF;
    v_tenant := OLD.tenant_id;
    v_journal := OLD.journal_id;
  END IF;

  SELECT status INTO v_status
    FROM public.journals
   WHERE tenant_id=v_tenant AND id=v_journal
   FOR UPDATE;
  IF NOT FOUND OR v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Journal lines can only be changed while the parent journal is draft' USING ERRCODE='55000';
  END IF;

  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION public.clothhub_guard_journal_line_mutation() OWNER TO clothhub_finance_executor;
DROP TRIGGER IF EXISTS trg_guard_journal_line_mutation ON journal_lines;
CREATE TRIGGER trg_guard_journal_line_mutation BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
FOR EACH ROW EXECUTE FUNCTION public.clothhub_guard_journal_line_mutation();

CREATE OR REPLACE FUNCTION public.clothhub_assert_posted_journal_balanced()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_tenant uuid; v_journal uuid; v_status text; v_count bigint;
        v_functional_debit numeric; v_functional_credit numeric;
BEGIN
  IF TG_TABLE_NAME='journals' THEN
    IF TG_OP='DELETE' THEN
      v_tenant := OLD.tenant_id; v_journal := OLD.id;
    ELSE
      v_tenant := NEW.tenant_id; v_journal := NEW.id;
    END IF;
  ELSE
    IF TG_OP='DELETE' THEN
      v_tenant := OLD.tenant_id; v_journal := OLD.journal_id;
    ELSE
      v_tenant := NEW.tenant_id; v_journal := NEW.journal_id;
    END IF;
  END IF;

  SELECT status INTO v_status FROM public.journals WHERE tenant_id=v_tenant AND id=v_journal;
  IF v_status IN ('posted','reversed') THEN
    SELECT count(*), COALESCE(sum(functional_debit),0), COALESCE(sum(functional_credit),0)
      INTO v_count, v_functional_debit, v_functional_credit
      FROM public.journal_lines WHERE tenant_id=v_tenant AND journal_id=v_journal;
    IF v_count < 2 OR v_functional_debit <> v_functional_credit THEN
      RAISE EXCEPTION 'Posted journal % is not functionally balanced (lines %, functional debit %, functional credit %)',
        v_journal, v_count, v_functional_debit, v_functional_credit USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION public.clothhub_assert_posted_journal_balanced() OWNER TO clothhub_finance_executor;
DROP TRIGGER IF EXISTS trg_assert_journal_balance ON journals;
CREATE TRIGGER trg_assert_journal_balance AFTER INSERT OR UPDATE ON journals
FOR EACH ROW EXECUTE FUNCTION public.clothhub_assert_posted_journal_balanced();
DROP TRIGGER IF EXISTS trg_assert_journal_line_balance ON journal_lines;
CREATE TRIGGER trg_assert_journal_line_balance AFTER INSERT OR UPDATE OR DELETE ON journal_lines
FOR EACH ROW EXECUTE FUNCTION public.clothhub_assert_posted_journal_balanced();

CREATE OR REPLACE FUNCTION public.clothhub_post_journal(p_tenant_id uuid, p_journal_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_journal public.journals%ROWTYPE; v_period public.fiscal_periods%ROWTYPE;
        v_count bigint; v_functional_debit numeric; v_functional_credit numeric; v_tenant_context uuid;
BEGIN
  v_tenant_context := NULLIF(current_setting('app.tenant_id', true),'')::uuid;
  IF v_tenant_context IS NULL OR v_tenant_context <> p_tenant_id THEN
    RAISE EXCEPTION 'Tenant context does not match journal tenant' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_journal FROM public.journals
   WHERE tenant_id=p_tenant_id AND id=p_journal_id FOR UPDATE;
  IF NOT FOUND OR v_journal.status <> 'draft' THEN
    RAISE EXCEPTION 'Journal does not exist or is not draft' USING ERRCODE='55000';
  END IF;

  SELECT * INTO v_period FROM public.fiscal_periods
   WHERE tenant_id=p_tenant_id AND id=v_journal.fiscal_period_id
     AND legal_entity_id=v_journal.legal_entity_id
   FOR UPDATE;
  IF NOT FOUND OR v_period.status <> 'open' THEN
    RAISE EXCEPTION 'Fiscal period is not open for posting' USING ERRCODE='55000';
  END IF;

  SELECT count(*), COALESCE(sum(functional_debit),0), COALESCE(sum(functional_credit),0)
    INTO v_count, v_functional_debit, v_functional_credit
    FROM public.journal_lines WHERE tenant_id=p_tenant_id AND journal_id=p_journal_id;
  IF v_count < 2 OR v_functional_debit <> v_functional_credit THEN
    RAISE EXCEPTION 'Journal must have at least two functionally balanced lines (lines %, functional debit %, functional credit %)',
      v_count, v_functional_debit, v_functional_credit USING ERRCODE='23514';
  END IF;

  UPDATE public.journals SET status='posted', posted_at=clock_timestamp()
   WHERE tenant_id=p_tenant_id AND id=p_journal_id;
END $$;
ALTER FUNCTION public.clothhub_post_journal(uuid,uuid) OWNER TO clothhub_finance_executor;
REVOKE ALL ON FUNCTION public.clothhub_post_journal(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.clothhub_post_journal(uuid,uuid) TO clothhub_app, clothhub_test_app;

-- Trigger functions cannot be called as ordinary SQL, but remove their default PUBLIC execution grants.
REVOKE ALL ON FUNCTION public.clothhub_guard_journal_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clothhub_guard_journal_line_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clothhub_assert_posted_journal_balanced() FROM PUBLIC;
-- Function ownership has been transferred; the executor no longer needs CREATE on public.
REVOKE CREATE ON SCHEMA public FROM clothhub_finance_executor;

DO $$
BEGIN
  IF has_schema_privilege('clothhub_app', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'clothhub_app must not have CREATE on public schema';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='clothhub_app' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'clothhub_app must remain NOSUPERUSER and NOBYPASSRLS';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='clothhub_finance_executor' AND (rolsuper OR rolbypassrls OR rolcanlogin)) THEN
    RAISE EXCEPTION 'clothhub_finance_executor must remain NOLOGIN, NOSUPERUSER and NOBYPASSRLS';
  END IF;
END $$;

COMMENT ON FUNCTION public.clothhub_post_journal(uuid,uuid) IS
  'Only starter posting boundary. Requires transaction-local app.tenant_id; locks journal and fiscal period; validates open period and balanced minimum two-line journal. Laravel must enforce actor permission/idempotency and invoke it in the same transaction. Reversal is a separate journal workflow and is not implemented by this function.';
