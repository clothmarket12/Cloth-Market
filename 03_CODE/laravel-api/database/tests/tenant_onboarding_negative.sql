-- Tenant onboarding lifecycle and restricted-role negative tests.
-- Run only on the disposable M0/M1/M2 CI database after migrations, RLS, grants and role setup.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO users (id, name, email, email_verified_at, password, created_at, updated_at)
VALUES (gen_random_uuid(), 'M2 change-request owner', 'm2-change-owner@example.test', CURRENT_TIMESTAMP, 'not-used', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS change_owner_id \gset

INSERT INTO users (id, name, email, email_verified_at, password, created_at, updated_at)
VALUES (gen_random_uuid(), 'M2 rejected owner', 'm2-rejected-owner@example.test', CURRENT_TIMESTAMP, 'not-used', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS rejected_owner_id \gset

INSERT INTO users (id, name, email, email_verified_at, password, created_at, updated_at)
VALUES (gen_random_uuid(), 'M2 platform reviewer', 'm2-reviewer@example.test', CURRENT_TIMESTAMP, 'not-used', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS platform_reviewer_id \gset

INSERT INTO platform_memberships (id, user_id, role_key, status, effective_from, created_at, updated_at)
VALUES (gen_random_uuid(), :'platform_reviewer_id', 'platform_tenant_verifier', 'active', CURRENT_TIMESTAMP - INTERVAL '1 minute', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

INSERT INTO tenants (id, country_code, tenant_slug, display_name, status, owner_user_id, terms_accepted_at, terms_version, submitted_at, created_at, updated_at)
VALUES (gen_random_uuid(), 'PK', 'm2-change-request-fixture', 'M2 Change Request Fixture', 'restricted', :'change_owner_id', CURRENT_TIMESTAMP, 'test-v1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS change_tenant_id \gset

INSERT INTO tenants (id, country_code, tenant_slug, display_name, status, owner_user_id, terms_accepted_at, terms_version, submitted_at, created_at, updated_at)
VALUES (gen_random_uuid(), 'PK', 'm2-rejected-fixture', 'M2 Rejected Fixture', 'restricted', :'rejected_owner_id', CURRENT_TIMESTAMP, 'test-v1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS rejected_tenant_id \gset

INSERT INTO tenant_memberships (id, tenant_id, user_id, status, role_key, joined_at, created_at, updated_at)
VALUES (gen_random_uuid(), :'change_tenant_id', :'change_owner_id', 'active', 'owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
       (gen_random_uuid(), :'rejected_tenant_id', :'rejected_owner_id', 'active', 'owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

INSERT INTO legal_entities (id, tenant_id, entity_code, legal_name, business_type, country_code, base_currency, registered_address, is_primary, status, created_at, updated_at)
VALUES (gen_random_uuid(), :'change_tenant_id', 'PRIMARY', 'Change Request Legal Entity', 'other', 'PK', 'PKR', '{}'::jsonb, TRUE, 'restricted', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS change_entity_id \gset

INSERT INTO legal_entities (id, tenant_id, entity_code, legal_name, business_type, country_code, base_currency, registered_address, is_primary, status, created_at, updated_at)
VALUES (gen_random_uuid(), :'rejected_tenant_id', 'PRIMARY', 'Rejected Legal Entity', 'other', 'PK', 'PKR', '{}'::jsonb, TRUE, 'restricted', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS rejected_entity_id \gset

INSERT INTO tenant_onboarding_submissions (id, tenant_id, submission_no, submitted_by, profile_snapshot, status, submitted_at, created_at, updated_at)
VALUES (gen_random_uuid(), :'change_tenant_id', 1, :'change_owner_id', '{}'::jsonb, 'changes_requested', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS change_submission_id \gset

INSERT INTO tenant_onboarding_submissions (id, tenant_id, submission_no, submitted_by, profile_snapshot, status, submitted_at, created_at, updated_at)
VALUES (gen_random_uuid(), :'rejected_tenant_id', 1, :'rejected_owner_id', '{}'::jsonb, 'rejected', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS rejected_submission_id \gset

INSERT INTO tenant_onboarding_reviews (id, tenant_id, submission_id, reviewed_by, decision, notes, reviewed_at, created_at, updated_at)
VALUES (gen_random_uuid(), :'change_tenant_id', :'change_submission_id', :'change_owner_id', 'request_changes', 'Fixture request changes', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
       (gen_random_uuid(), :'rejected_tenant_id', :'rejected_submission_id', :'rejected_owner_id', 'reject', 'Fixture rejection', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

SET LOCAL ROLE clothhub_test_app;
SELECT set_config('app.user_id', :'change_owner_id', true);
SELECT set_config('app.tenant_id', :'change_tenant_id', true);

-- A tenant owner must not activate a restricted legal entity directly.
DO $$
DECLARE affected integer;
BEGIN
    BEGIN
        UPDATE legal_entities SET status = 'active' WHERE tenant_id = current_setting('app.tenant_id')::uuid;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 THEN
            RAISE EXCEPTION 'M2 negative test inconclusive: legal entity row was not visible to its owner';
        END IF;
        RAISE EXCEPTION 'M2 negative test failed: owner activated legal entity directly';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: owner cannot directly activate legal entity';
    END;
END $$;

-- Verification and restriction audit fields remain platform-controlled even when an owner
-- has a valid change-request resubmission transition.
DO $$
DECLARE affected integer;
BEGIN
    BEGIN
        UPDATE tenants
           SET status = 'pending_review', verified_at = CURRENT_TIMESTAMP, verified_by = current_setting('app.user_id')::uuid
         WHERE id = current_setting('app.tenant_id')::uuid;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 THEN
            RAISE EXCEPTION 'M2 negative test inconclusive: tenant row was not visible for resubmission';
        END IF;
        RAISE EXCEPTION 'M2 negative test failed: owner altered platform verification fields';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: tenant owner cannot change verification audit fields';
    END;
END $$;

-- An owner may move restricted -> pending_review only when latest review is request_changes.
UPDATE tenants SET status = 'pending_review', submitted_at = CURRENT_TIMESTAMP
WHERE id = current_setting('app.tenant_id')::uuid;
DO $$
DECLARE current_status text;
BEGIN
    SELECT status INTO current_status FROM tenants WHERE id = current_setting('app.tenant_id')::uuid;
    IF current_status IS DISTINCT FROM 'pending_review' THEN
        RAISE EXCEPTION 'M2 negative test failed: change-request owner could not resubmit';
    END IF;
END $$;
UPDATE legal_entities SET status = 'pending_review' WHERE tenant_id = current_setting('app.tenant_id')::uuid;

INSERT INTO tenant_onboarding_submissions (id, tenant_id, submission_no, submitted_by, profile_snapshot, status, submitted_at, created_at, updated_at)
VALUES (gen_random_uuid(), current_setting('app.tenant_id')::uuid, 2, current_setting('app.user_id')::uuid, '{"resubmission":true}'::jsonb, 'pending_review', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
RETURNING id AS resubmission_id \gset

INSERT INTO tenant_onboarding_idempotency (id, tenant_id, user_id, idempotency_key, request_hash, submission_id, created_at, updated_at)
VALUES (gen_random_uuid(), current_setting('app.tenant_id')::uuid, current_setting('app.user_id')::uuid, 'ci-resubmission-key', repeat('a',64), :'resubmission_id', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- A real reviewer may change decision/status fields but cannot rewrite the submitted profiles.
SELECT set_config('app.user_id', :'platform_reviewer_id', true);
SELECT set_config('app.tenant_id', :'change_tenant_id', true);
SELECT set_config('app.platform_review', '1', true);
DO $$
DECLARE affected integer;
BEGIN
    BEGIN
        UPDATE tenants SET display_name = 'Tampered by reviewer' WHERE id = current_setting('app.tenant_id')::uuid;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 THEN RAISE EXCEPTION 'M2 negative test inconclusive: platform tenant row not visible'; END IF;
        RAISE EXCEPTION 'M2 negative test failed: reviewer rewrote tenant profile fields';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: platform reviewer cannot rewrite tenant profile through review update';
    END;
    BEGIN
        UPDATE legal_entities SET legal_name = 'Tampered legal entity' WHERE tenant_id = current_setting('app.tenant_id')::uuid;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 THEN RAISE EXCEPTION 'M2 negative test inconclusive: platform legal entity not visible'; END IF;
        RAISE EXCEPTION 'M2 negative test failed: reviewer rewrote legal entity profile fields';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: platform reviewer cannot rewrite legal entity profile through review update';
    END;
    BEGIN
        UPDATE tenant_onboarding_submissions SET profile_snapshot = '{"tampered":true}'::jsonb
        WHERE tenant_id = current_setting('app.tenant_id')::uuid AND submission_no = 2;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 THEN RAISE EXCEPTION 'M2 negative test inconclusive: submission not visible'; END IF;
        RAISE EXCEPTION 'M2 negative test failed: reviewer rewrote immutable submission snapshot';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: platform reviewer cannot rewrite immutable submission snapshot';
    END;
END $$;
SELECT set_config('app.platform_review', '', true);

-- A rejected application must not be reopened by its owner. The rewrite is
-- blocked either by the RLS row filter (no matching UPDATE policy) or by the
-- clothhub_guard_tenant_review_fields trigger (the owner is not a
-- change-request owner); both are passes as long as the row is unchanged.
SELECT set_config('app.user_id', :'rejected_owner_id', true);
SELECT set_config('app.tenant_id', :'rejected_tenant_id', true);
DO $$
BEGIN
    BEGIN
        UPDATE tenants SET status = 'pending_review' WHERE id = current_setting('app.tenant_id')::uuid;
    EXCEPTION WHEN insufficient_privilege THEN
        NULL; -- lifecycle guard rejected the rewrite (expected, errcode 42501)
    END;
    IF EXISTS (SELECT 1 FROM tenants WHERE id = current_setting('app.tenant_id')::uuid AND status = 'pending_review') THEN
        RAISE EXCEPTION 'M2 negative test failed: rejected application was reopened';
    END IF;
    RAISE NOTICE 'PASS: rejected application cannot be reopened by tenant owner';
END $$;

ROLLBACK;
