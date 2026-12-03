-- M3 product-catalogue database invariants.
-- Run only on a disposable database after Laravel migrations 001-011.
-- This runs with a database owner/superuser so the checks are independent of RLS visibility;
-- RLS behavior itself is tested separately using clothhub_test_app.
BEGIN;
DO $$
DECLARE
    t uuid := gen_random_uuid();
    product_a uuid := gen_random_uuid();
    product_b uuid := gen_random_uuid();
    variant_a uuid := gen_random_uuid();
    category_a uuid := gen_random_uuid();
    category_b uuid := gen_random_uuid();
    price_book uuid := gen_random_uuid();
BEGIN
    INSERT INTO tenants(id,country_code,tenant_slug,display_name,status)
    VALUES (t,'PK','catalogue-test-'||substr(t::text,1,8),'Catalogue constraint test','active');

    INSERT INTO products(id,tenant_id,style_code,name,product_status,visibility,default_locale,default_slug)
    VALUES (product_a,t,'CAT-A','Catalogue A','draft','private','en','catalogue-a'),
           (product_b,t,'CAT-B','Catalogue B','draft','private','en','catalogue-b');

    -- Product slugs are unique per tenant and locale.
    BEGIN
        UPDATE products SET default_slug='catalogue-a' WHERE tenant_id=t AND id=product_b;
        RAISE EXCEPTION 'FAILED: duplicate product slug accepted';
    EXCEPTION WHEN unique_violation THEN
        RAISE NOTICE 'PASS: tenant/locale product slug uniqueness';
    END;

    INSERT INTO product_categories(id,tenant_id,category_code,name,slug)
    VALUES (category_a,t,'ROOT','Root','root'),(category_b,t,'CHILD','Child','child');
    UPDATE product_categories SET parent_id=category_a WHERE tenant_id=t AND id=category_b;
    BEGIN
        UPDATE product_categories SET parent_id=category_b WHERE tenant_id=t AND id=category_a;
        RAISE EXCEPTION 'FAILED: category hierarchy cycle accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'PASS: category hierarchy cycle rejected';
    END;

    -- Create a valid parent product/SKU for media, barcode and price tests.
    INSERT INTO product_variants(id,tenant_id,product_id,sku,variant_status)
    VALUES (variant_a,t,product_a,'CAT-A-SKU','active');

    INSERT INTO product_media(id,tenant_id,product_id,media_type,source_type,object_key,is_primary,processing_status)
    VALUES (gen_random_uuid(),t,product_a,'image','object_storage','catalogue-test/primary.jpg',true,'ready');
    BEGIN
        INSERT INTO product_media(id,tenant_id,product_id,media_type,source_type,object_key,is_primary,processing_status)
        VALUES (gen_random_uuid(),t,product_a,'image','object_storage','catalogue-test/second-primary.jpg',true,'ready');
        RAISE EXCEPTION 'FAILED: second primary image accepted';
    EXCEPTION WHEN unique_violation THEN
        RAISE NOTICE 'PASS: only one primary image per product';
    END;

    BEGIN
        INSERT INTO product_media(id,tenant_id,product_id,media_type,source_type,object_key,duration_seconds,width,height)
        VALUES (gen_random_uuid(),t,product_a,'uploaded_video','object_storage','catalogue-test/short.mp4',14,1280,720);
        RAISE EXCEPTION 'FAILED: uploaded video shorter than 15 seconds accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'PASS: uploaded video minimum duration';
    END;

    BEGIN
        INSERT INTO product_media(id,tenant_id,product_id,media_type,source_type,object_key,duration_seconds,width,height)
        VALUES (gen_random_uuid(),t,product_a,'uploaded_video','object_storage','catalogue-test/1080p.mp4',30,1920,1080);
        RAISE EXCEPTION 'FAILED: uploaded video above 720p accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'PASS: uploaded video maximum 720p';
    END;

    INSERT INTO product_barcodes(id,tenant_id,variant_id,barcode_value,normalized_value,barcode_kind,symbology,is_primary)
    VALUES (gen_random_uuid(),t,variant_a,'4006381333931','4006381333931','external','ean13',true);
    BEGIN
        INSERT INTO product_barcodes(id,tenant_id,variant_id,barcode_value,normalized_value,barcode_kind,symbology,is_primary)
        VALUES (gen_random_uuid(),t,variant_a,'4006381333931','4006381333931','alias','ean13',false);
        RAISE EXCEPTION 'FAILED: duplicate active barcode accepted';
    EXCEPTION WHEN unique_violation THEN
        RAISE NOTICE 'PASS: active barcode values unique per tenant';
    END;

    INSERT INTO price_books(id,tenant_id,book_code,name,price_type,currency_code,scope_type,status)
    VALUES (price_book,t,'RETAIL','Retail','retail','PKR','tenant','active');
    INSERT INTO price_book_entries(id,tenant_id,price_book_id,variant_id,amount,valid_from)
    VALUES (gen_random_uuid(),t,price_book,variant_a,1000,now());
    BEGIN
        INSERT INTO price_book_entries(id,tenant_id,price_book_id,variant_id,amount,valid_from)
        VALUES (gen_random_uuid(),t,price_book,variant_a,1100,now()+interval '1 hour');
        RAISE EXCEPTION 'FAILED: overlapping effective price entry accepted';
    EXCEPTION WHEN SQLSTATE '23P01' THEN
        RAISE NOTICE 'PASS: overlapping effective price entry rejected';
    END;
END $$;
ROLLBACK;
