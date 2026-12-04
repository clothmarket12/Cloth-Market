-- Negative FK tests for 004_semantic_composite_constraints_v1.sql.
-- Run only against a disposable empty database after schema + semantic constraint overlay.
BEGIN;
DO $$
DECLARE
  t uuid := gen_random_uuid();
  le_a uuid := gen_random_uuid(); le_b uuid := gen_random_uuid();
  br_a uuid := gen_random_uuid(); br_b uuid := gen_random_uuid();
  loc_a uuid := gen_random_uuid(); loc_b uuid := gen_random_uuid();
  p_a uuid := gen_random_uuid(); p_b uuid := gen_random_uuid();
  v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid();
  reg_a uuid := gen_random_uuid(); reg_b uuid := gen_random_uuid();
  dev_a uuid := gen_random_uuid(); lease_a uuid := gen_random_uuid();
  account_a uuid := gen_random_uuid(); account_b uuid := gen_random_uuid();
  period_a uuid := gen_random_uuid(); period_b uuid := gen_random_uuid();
  journal_a uuid := gen_random_uuid();
BEGIN
  INSERT INTO tenants(id,country_code,tenant_slug,display_name,lifecycle_status)
    VALUES(t,'PK','semantic-test-'||substr(t::text,1,8),'Semantic FK Test','active');
  INSERT INTO legal_entities(id,tenant_id,country_code,legal_name,functional_currency,timezone)
    VALUES(le_a,t,'PK','Entity A','PKR','Asia/Karachi'),(le_b,t,'PK','Entity B','PKR','Asia/Karachi');
  INSERT INTO branches(id,tenant_id,legal_entity_id,branch_code,name,timezone)
    VALUES(br_a,t,le_a,'A','Branch A','Asia/Karachi'),(br_b,t,le_b,'B','Branch B','Asia/Karachi');
  INSERT INTO stock_locations(id,tenant_id,branch_id,location_code,location_type)
    VALUES(loc_a,t,br_a,'A-MAIN','sellable'),(loc_b,t,br_b,'B-MAIN','sellable');
  INSERT INTO registers(id,tenant_id,branch_id,register_code)
    VALUES(reg_a,t,br_a,'A-POS'),(reg_b,t,br_b,'B-POS');
  INSERT INTO products(id,tenant_id,style_code,name) VALUES(p_a,t,'A-STYLE','Product A'),(p_b,t,'B-STYLE','Product B');
  INSERT INTO product_variants(id,tenant_id,product_id,sku) VALUES(v_a,t,p_a,'A-SKU'),(v_b,t,p_b,'B-SKU');
  INSERT INTO devices(id,tenant_id,branch_id,register_id,device_public_key,platform,app_version)
    VALUES(dev_a,t,br_a,reg_a,'semantic-test-key','tauri_windows','test');

  -- Same tenant but a stock location from another branch must fail.
  BEGIN
    INSERT INTO stock_balances(id,tenant_id,branch_id,stock_location_id,variant_id)
      VALUES(gen_random_uuid(),t,br_b,loc_a,v_a);
    RAISE EXCEPTION 'FAILED: cross-branch stock balance accepted';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: stock balance branch/location tuple'; END;

  -- Same tenant but media variant belongs to a different product must fail.
  BEGIN
    INSERT INTO product_media(id,tenant_id,product_id,variant_id,media_type,source_type,object_key)
      VALUES(gen_random_uuid(),t,p_a,v_b,'image','object_storage','semantic-test/image.jpg');
    RAISE EXCEPTION 'FAILED: media accepted variant from another product';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: media product/variant tuple'; END;

  -- Device register must belong to the same branch.
  BEGIN
    INSERT INTO devices(id,tenant_id,branch_id,register_id,device_public_key,platform,app_version)
      VALUES(gen_random_uuid(),t,br_a,reg_b,'semantic-test-invalid-key','tauri_windows','test');
    RAISE EXCEPTION 'FAILED: device accepted register from another branch';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: device/register branch tuple'; END;

  -- Lease device must be registered to the lease branch.
  BEGIN
    INSERT INTO offline_quota_leases(id,tenant_id,device_id,branch_id,issued_at,expires_at,lease_version,signature)
      VALUES(lease_a,t,dev_a,br_b,now(),now()+interval '1 day',1,'sig');
    RAISE EXCEPTION 'FAILED: offline lease accepted device from another branch';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: offline lease/device branch tuple'; END;

  -- Sale legal entity must match branch legal entity.
  BEGIN
    INSERT INTO sales(id,tenant_id,legal_entity_id,branch_id,sale_number,sale_status,currency_code,subtotal,discount_total,tax_total,total,occurred_at,idempotency_key)
      VALUES(gen_random_uuid(),t,le_a,br_b,'BAD-ENTITY','provisional','PKR',0,0,0,0,now(),'bad-entity-'||t::text);
    RAISE EXCEPTION 'FAILED: sale accepted branch from another legal entity';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: sale branch/legal-entity tuple'; END;

  INSERT INTO chart_accounts(id,tenant_id,legal_entity_id,account_code,account_name,account_type)
    VALUES(account_a,t,le_a,'1000','Cash A','asset'),(account_b,t,le_b,'1000','Cash B','asset');
  INSERT INTO fiscal_periods(id,tenant_id,legal_entity_id,fiscal_year,period_no,starts_on,ends_on,status)
    VALUES(period_a,t,le_a,'2026',1,'2026-01-01','2026-12-31','open'),
          (period_b,t,le_b,'2026',1,'2026-01-01','2026-12-31','open');
  INSERT INTO journals(id,tenant_id,legal_entity_id,fiscal_period_id,journal_no,source_type,source_id,status,idempotency_key)
    VALUES(journal_a,t,le_a,period_a,'J-A','test',gen_random_uuid(),'draft','journal-'||t::text);
  -- The journal-line mutation guard is SECURITY DEFINER and reads the parent
  -- journal under FORCE RLS as the finance executor role, so the tenant
  -- context must be set exactly as the application sets it before any
  -- journal-line write.
  PERFORM set_config('app.tenant_id', t::text, true);
  -- A line's functional currency must match the legal entity's book currency.
  BEGIN
    INSERT INTO journal_lines(id,tenant_id,journal_id,account_id,legal_entity_id,debit,credit,currency_code,
        functional_currency_code,functional_debit,functional_credit,exchange_rate_to_functional,exchange_rate_source)
      VALUES(gen_random_uuid(),t,journal_a,account_a,le_a,10,0,'USD','INR',2780,0,278,'fixture');
    RAISE EXCEPTION 'FAILED: journal line accepted a non-functional currency';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: journal line functional currency matches legal entity'; END;

  -- The stored functional amount must equal the transaction amount times the FX-rate snapshot.
  BEGIN
    INSERT INTO journal_lines(id,tenant_id,journal_id,account_id,legal_entity_id,debit,credit,currency_code,
        functional_currency_code,functional_debit,functional_credit,exchange_rate_to_functional,exchange_rate_source)
      VALUES(gen_random_uuid(),t,journal_a,account_a,le_a,10,0,'USD','PKR',2700,0,278,'fixture');
    RAISE EXCEPTION 'FAILED: journal line accepted inconsistent FX conversion';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS: journal line functional amount matches FX rate snapshot'; END;

  -- Journal line may not use an account from another legal entity.
  BEGIN
    INSERT INTO journal_lines(id,tenant_id,journal_id,account_id,legal_entity_id,debit,credit,currency_code,
        functional_currency_code,functional_debit,functional_credit,exchange_rate_to_functional,exchange_rate_source)
      VALUES(gen_random_uuid(),t,journal_a,account_b,le_a,10,0,'PKR','PKR',10,0,1,'same_currency');
    RAISE EXCEPTION 'FAILED: journal line accepted another entity account';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: journal/account legal-entity tuple'; END;

  -- Quota lease line location must belong to the same branch as the lease.
  INSERT INTO offline_quota_leases(id,tenant_id,device_id,branch_id,issued_at,expires_at,lease_version,signature)
    VALUES(lease_a,t,dev_a,br_a,now(),now()+interval '1 day',2,'sig-valid');
  BEGIN
    -- branch_id is the lease's branch (br_a); loc_b belongs to br_b, so the
    -- (tenant_id, branch_id, stock_location_id) composite FK must reject it.
    INSERT INTO offline_quota_lease_lines(id,tenant_id,lease_id,variant_id,stock_location_id,branch_id,allocated_qty)
      VALUES(gen_random_uuid(),t,lease_a,v_a,loc_b,br_a,1);
    RAISE EXCEPTION 'FAILED: quota line accepted another branch location';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: quota line location/lease branch tuple'; END;

  -- A sale may not refer to another branch's register or device.
  BEGIN
    INSERT INTO sales(id,tenant_id,legal_entity_id,branch_id,register_id,sale_number,sale_status,currency_code,subtotal,discount_total,tax_total,total,occurred_at,idempotency_key)
      VALUES(gen_random_uuid(),t,le_a,br_a,reg_b,'BAD-REGISTER','provisional','PKR',0,0,0,0,now(),'bad-reg-'||t::text);
    RAISE EXCEPTION 'FAILED: sale accepted register from another branch';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: sale/register branch tuple'; END;
  BEGIN
    INSERT INTO sales(id,tenant_id,legal_entity_id,branch_id,device_id,sale_number,sale_status,currency_code,subtotal,discount_total,tax_total,total,occurred_at,idempotency_key)
      VALUES(gen_random_uuid(),t,le_a,br_a,dev_a,'OK-DEVICE','provisional','PKR',0,0,0,0,now(),'ok-dev-'||t::text);
    -- Valid device/branch pair must pass; delete it before next test.
    DELETE FROM sales WHERE tenant_id=t AND sale_number='OK-DEVICE';
  END;

  -- The journal fiscal period must belong to the same legal entity.
  BEGIN
    INSERT INTO journals(id,tenant_id,legal_entity_id,fiscal_period_id,journal_no,source_type,source_id,status,idempotency_key)
      VALUES(gen_random_uuid(),t,le_a,period_b,'BAD-PERIOD','test',gen_random_uuid(),'draft','bad-period-'||t::text);
    RAISE EXCEPTION 'FAILED: journal accepted another entity fiscal period';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: journal/period legal-entity tuple'; END;
  -- Journal line branch must be part of the journal legal entity.
  BEGIN
    INSERT INTO journal_lines(id,tenant_id,journal_id,account_id,legal_entity_id,branch_id,debit,credit,currency_code,
        functional_currency_code,functional_debit,functional_credit,exchange_rate_to_functional,exchange_rate_source)
      VALUES(gen_random_uuid(),t,journal_a,account_a,le_a,br_b,10,0,'PKR','PKR',10,0,1,'same_currency');
    RAISE EXCEPTION 'FAILED: journal line accepted branch from another entity';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: journal line branch/legal-entity tuple'; END;

  -- A review variant must belong to the product named by that review.
  BEGIN
    INSERT INTO product_reviews(id,tenant_id,product_id,variant_id,customer_id,stars,comment)
      VALUES(gen_random_uuid(),t,p_a,v_b,gen_random_uuid(),5,'cross-product variant must reject');
    RAISE EXCEPTION 'FAILED: review accepted variant from another product';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS: review product/variant tuple'; END;

END $$;
ROLLBACK;
