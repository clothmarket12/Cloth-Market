-- ClothHub separate journal reversal reference overlay v1.
-- Apply after 004 semantic constraints, 005 transaction-local RLS and 006 posting guards.
-- Disposable reference DB only. A reversal is a new posted journal; the source is never rewritten.

-- Temporary CREATE is required for ALTER FUNCTION OWNER; it is revoked below.
GRANT USAGE, CREATE ON SCHEMA public TO clothhub_finance_executor;

ALTER TABLE journals ADD COLUMN reversal_of_journal_id uuid;
ALTER TABLE journals ADD COLUMN reversal_reason text;
ALTER TABLE journals ADD CONSTRAINT fk_journal_reversal_source_same_tenant
  FOREIGN KEY (tenant_id, reversal_of_journal_id) REFERENCES journals (tenant_id, id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX uq_journals_one_reversal_per_source
  ON journals (tenant_id, reversal_of_journal_id) WHERE reversal_of_journal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.clothhub_validate_reversal_journal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_source public.journals%ROWTYPE; v_context uuid;
BEGIN
  IF NEW.reversal_of_journal_id IS NULL THEN
    IF NEW.reversal_reason IS NOT NULL THEN
      RAISE EXCEPTION 'reversal_reason requires reversal_of_journal_id' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  v_context := NULLIF(current_setting('app.tenant_id', true),'')::uuid;
  IF v_context IS NULL OR v_context <> NEW.tenant_id THEN
    RAISE EXCEPTION 'Tenant context is required for a reversal journal' USING ERRCODE='42501';
  END IF;
  IF NEW.status <> 'draft' OR NEW.source_type <> 'journal_reversal'
     OR NEW.source_id <> NEW.reversal_of_journal_id OR NEW.reversal_reason IS NULL
     OR length(btrim(NEW.reversal_reason)) = 0 THEN
    RAISE EXCEPTION 'Invalid separate reversal journal metadata' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_source FROM public.journals
   WHERE tenant_id=NEW.tenant_id AND id=NEW.reversal_of_journal_id FOR UPDATE;
  IF NOT FOUND OR v_source.status <> 'posted' OR v_source.reversal_of_journal_id IS NOT NULL
     OR v_source.legal_entity_id <> NEW.legal_entity_id THEN
    RAISE EXCEPTION 'Only a posted original journal from the same legal entity may be reversed' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION public.clothhub_validate_reversal_journal() OWNER TO clothhub_finance_executor;
REVOKE CREATE ON SCHEMA public FROM clothhub_finance_executor;
REVOKE ALL ON FUNCTION public.clothhub_validate_reversal_journal() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_validate_reversal_journal ON journals;
CREATE TRIGGER trg_validate_reversal_journal BEFORE INSERT ON journals
FOR EACH ROW EXECUTE FUNCTION public.clothhub_validate_reversal_journal();

COMMENT ON COLUMN journals.reversal_of_journal_id IS 'Source journal UUID for a separate equal-and-opposite reversal; original journal remains immutable and posted.';
COMMENT ON COLUMN journals.reversal_reason IS 'Required auditable reason for a separate journal reversal.';
