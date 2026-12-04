-- Run on a disposable full-reference database after SQL overlays 004, 005 and 006.
-- CI invokes this after the finance test-role grants, in a transaction that is rolled back.
BEGIN;
CREATE TEMP TABLE acct_test_ids (
  tenant_id uuid, legal_entity_id uuid, period_open uuid,
  journal_bad uuid, journal_ok uuid, journal_closed_period uuid, journal_fx uuid
);
GRANT SELECT ON acct_test_ids TO clothhub_test_app;
DO $$
DECLARE t uuid:=gen_random_uuid(); le uuid:=gen_random_uuid(); br uuid:=gen_random_uuid();
        period_open uuid:=gen_random_uuid(); period_closed uuid:=gen_random_uuid();
        account_dr uuid:=gen_random_uuid(); account_cr uuid:=gen_random_uuid();
        journal_bad uuid:=gen_random_uuid(); journal_ok uuid:=gen_random_uuid(); journal_closed uuid:=gen_random_uuid();
        journal_fx uuid:=gen_random_uuid();
BEGIN
  INSERT INTO tenants(id,country_code,tenant_slug,display_name,lifecycle_status)
    VALUES(t,'PK','acct-'||substr(t::text,1,8),'Accounting test','active');
  INSERT INTO legal_entities(id,tenant_id,country_code,legal_name,functional_currency,timezone)
    VALUES(le,t,'PK','Accounting entity','PKR','Asia/Karachi');
  INSERT INTO branches(id,tenant_id,legal_entity_id,branch_code,name,timezone)
    VALUES(br,t,le,'ACCT','Accounting branch','Asia/Karachi');
  INSERT INTO fiscal_periods(id,tenant_id,legal_entity_id,fiscal_year,period_no,starts_on,ends_on,status)
    VALUES(period_open,t,le,'2026',1,'2026-01-01','2026-06-30','open'),
          (period_closed,t,le,'2026',2,'2026-07-01','2026-12-31','closed');
  INSERT INTO chart_accounts(id,tenant_id,legal_entity_id,account_code,account_name,account_type) VALUES
    (account_dr,t,le,'1000','Cash','asset'),(account_cr,t,le,'4000','Sales','income');
  INSERT INTO journals(id,tenant_id,legal_entity_id,fiscal_period_id,journal_no,source_type,source_id,status,idempotency_key) VALUES
    (journal_bad,t,le,period_open,'BAD','test',gen_random_uuid(),'draft','bad-'||t::text),
    (journal_ok,t,le,period_open,'OK','test',gen_random_uuid(),'draft','ok-'||t::text),
    (journal_closed,t,le,period_closed,'CLOSED','test',gen_random_uuid(),'draft','closed-'||t::text),
    (journal_fx,t,le,period_open,'FX','test',gen_random_uuid(),'draft','fx-'||t::text);
  -- The journal-line mutation guard is SECURITY DEFINER and reads the parent
  -- journal under FORCE RLS as the finance executor role, so the tenant
  -- context must be set before the fixture journal lines (the later
  -- clothhub_test_app phase re-sets the same context).
  PERFORM set_config('app.tenant_id', t::text, true);
  INSERT INTO journal_lines(
    id,tenant_id,journal_id,account_id,legal_entity_id,branch_id,
    debit,credit,currency_code,functional_currency_code,functional_debit,functional_credit,
    exchange_rate_to_functional,exchange_rate_source
  ) VALUES
    -- Transaction amounts happen to total 100 on each side, but functional amounts do not.
    (gen_random_uuid(),t,journal_bad,account_dr,le,br,100,0,'USD','PKR',27800,0,278,'fixture'),
    (gen_random_uuid(),t,journal_bad,account_cr,le,br,0,100,'EUR','PKR',0,27799,277.99,'fixture'),
    (gen_random_uuid(),t,journal_ok,account_dr,le,br,100,0,'PKR','PKR',100,0,1,'same_currency'),
    (gen_random_uuid(),t,journal_ok,account_cr,le,br,0,100,'PKR','PKR',0,100,1,'same_currency'),
    (gen_random_uuid(),t,journal_closed,account_dr,le,br,100,0,'PKR','PKR',100,0,1,'same_currency'),
    (gen_random_uuid(),t,journal_closed,account_cr,le,br,0,100,'PKR','PKR',0,100,1,'same_currency'),
    -- A valid multi-currency journal balances in the legal entity's PKR functional currency.
    (gen_random_uuid(),t,journal_fx,account_dr,le,br,100,0,'USD','PKR',27800,0,278,'fixture'),
    (gen_random_uuid(),t,journal_fx,account_cr,le,br,0,27800,'PKR','PKR',0,27800,1,'same_currency');
  INSERT INTO acct_test_ids VALUES(t,le,period_open,journal_bad,journal_ok,journal_closed,journal_fx);
END $$;

SET LOCAL ROLE clothhub_test_app;
SELECT set_config('app.tenant_id', tenant_id::text, true),
       set_config('test.tenant_id', tenant_id::text, true),
       set_config('test.journal_ok', journal_ok::text, true)
  FROM acct_test_ids;
DO $$
DECLARE t uuid; bad_id uuid; ok_id uuid; closed_id uuid; fx_id uuid;
BEGIN
  SELECT tenant_id,journal_bad,journal_ok,journal_closed_period,journal_fx
    INTO t,bad_id,ok_id,closed_id,fx_id FROM acct_test_ids;

  BEGIN
    UPDATE journals SET status='posted',posted_at=now() WHERE tenant_id=t AND id=ok_id;
    RAISE EXCEPTION 'FAILED: direct journal status update succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: direct journal posting denied';
  END;

  BEGIN
    PERFORM public.clothhub_post_journal(t,bad_id);
    RAISE EXCEPTION 'FAILED: unbalanced journal posted';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'PASS: functionally unbalanced transaction amounts rejected';
  END;

  BEGIN
    PERFORM public.clothhub_post_journal(t,closed_id);
    RAISE EXCEPTION 'FAILED: journal posted to closed fiscal period';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    RAISE NOTICE 'PASS: closed fiscal period rejected';
  END;

  PERFORM public.clothhub_post_journal(t,ok_id);
  IF (SELECT status FROM journals WHERE tenant_id=t AND id=ok_id) <> 'posted' THEN
    RAISE EXCEPTION 'FAILED: balanced journal not posted';
  END IF;

  PERFORM public.clothhub_post_journal(t,fx_id);
  IF (SELECT status FROM journals WHERE tenant_id=t AND id=fx_id) <> 'posted' THEN
    RAISE EXCEPTION 'FAILED: multi-currency functional-balanced journal not posted';
  END IF;
  RAISE NOTICE 'PASS: mixed transaction currencies post when functional-currency totals balance';

  -- A reversal is a new journal with inverted transaction and functional amounts.
  INSERT INTO journals(id,tenant_id,legal_entity_id,fiscal_period_id,journal_no,source_type,source_id,status,idempotency_key,reversal_of_journal_id,reversal_reason)
  SELECT gen_random_uuid(),tenant_id,legal_entity_id,period_open,'REV-OK','journal_reversal',journal_ok,'draft','rev-'||tenant_id::text,journal_ok,'Correction approved'
    FROM acct_test_ids;
  INSERT INTO journal_lines(id,tenant_id,journal_id,account_id,legal_entity_id,branch_id,debit,credit,currency_code,functional_currency_code,functional_debit,functional_credit,exchange_rate_to_functional,exchange_rate_source,exchange_rate_at,description)
  SELECT gen_random_uuid(),jl.tenant_id,(SELECT id FROM journals WHERE tenant_id=jl.tenant_id AND journal_no='REV-OK'),
    jl.account_id,jl.legal_entity_id,jl.branch_id,jl.credit,jl.debit,jl.currency_code,jl.functional_currency_code,
    jl.functional_credit,jl.functional_debit,jl.exchange_rate_to_functional,jl.exchange_rate_source,jl.exchange_rate_at,'Automated reversal test'
  FROM journal_lines jl WHERE jl.tenant_id=t AND jl.journal_id=ok_id;
  PERFORM public.clothhub_post_journal(t,(SELECT id FROM journals WHERE tenant_id=t AND journal_no='REV-OK'));
  IF (SELECT status FROM journals WHERE tenant_id=t AND journal_no='REV-OK') <> 'posted' THEN
    RAISE EXCEPTION 'FAILED: separate reversal journal did not post';
  END IF;
  BEGIN
    INSERT INTO journals(id,tenant_id,legal_entity_id,fiscal_period_id,journal_no,source_type,source_id,status,idempotency_key,reversal_of_journal_id,reversal_reason)
    SELECT gen_random_uuid(),x.tenant_id,j.legal_entity_id,j.fiscal_period_id,'REV-DUP','journal_reversal',x.journal_ok,'draft','rev-dup-'||x.tenant_id::text,x.journal_ok,'Duplicate reversal'
    FROM acct_test_ids x JOIN journals j ON j.tenant_id=x.tenant_id AND j.id=x.journal_ok;
    RAISE EXCEPTION 'FAILED: duplicate reversal of same journal was accepted';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'PASS: only one separate reversal journal can reference an original';
  END;

  BEGIN
    UPDATE journal_lines SET description='tamper' WHERE tenant_id=t AND journal_id=ok_id;
    RAISE EXCEPTION 'FAILED: posted journal line mutation succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    RAISE NOTICE 'PASS: posted journal lines immutable';
  END;
END $$;

-- Prove even the non-login SECURITY DEFINER owner cannot mutate a posted journal to reversed.
SET LOCAL ROLE clothhub_finance_executor;
DO $$
DECLARE t uuid; ok_id uuid;
BEGIN
  t := current_setting('test.tenant_id', true)::uuid;
  ok_id := current_setting('test.journal_ok', true)::uuid;
  BEGIN
    UPDATE journals SET status='reversed' WHERE tenant_id=t AND id=ok_id;
    RAISE EXCEPTION 'FAILED: in-place posted-to-reversed transition succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    RAISE NOTICE 'PASS: in-place reversal rejected; a separate reversal journal is required';
  END;
END $$;

-- The test owner can inspect trigger-level protection independently from runtime grants.
RESET ROLE;
DO $$
DECLARE t uuid; ok_id uuid;
BEGIN
  t := current_setting('test.tenant_id', true)::uuid;
  ok_id := current_setting('test.journal_ok', true)::uuid;
  BEGIN
    DELETE FROM journals WHERE tenant_id=t AND id=ok_id;
    RAISE EXCEPTION 'FAILED: posted journal delete succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    RAISE NOTICE 'PASS: posted journal deletion rejected by trigger';
  END;
END $$;
ROLLBACK;
