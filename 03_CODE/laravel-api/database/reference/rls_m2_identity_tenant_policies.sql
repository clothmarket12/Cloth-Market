-- M2 identity / tenant onboarding RLS overlay.
-- Apply after starter migrations and rls_app_role_policies.sql on a disposable PostgreSQL database.
-- Global identity/platform membership is self-readable. Tenant creation is limited to a self-owned
-- pending tenant in the active country plane; tenant membership bootstrap can only create the
-- caller's owner membership. Platform tenant-review writes require a platform verifier role.

BEGIN;

ALTER TABLE tenant_creation_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_idempotency FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_creation_idempotency_self ON tenant_creation_idempotency;
CREATE POLICY tenant_creation_idempotency_self ON tenant_creation_idempotency
    USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
    WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE platform_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_memberships_self_read ON platform_memberships;
CREATE POLICY platform_memberships_self_read ON platform_memberships
    FOR SELECT USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS tenants_self_create ON tenants;
CREATE POLICY tenants_self_create ON tenants
    FOR INSERT WITH CHECK (
        owner_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND country_code = NULLIF(current_setting('app.active_country', true), '')
        AND status = 'pending_review'
    );

DROP POLICY IF EXISTS tenants_platform_read ON tenants;
CREATE POLICY tenants_platform_read ON tenants
    FOR SELECT USING (EXISTS (
        SELECT 1 FROM platform_memberships pm
        WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
          AND pm.status = 'active'
          AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
    ));

DROP POLICY IF EXISTS tenants_platform_update ON tenants;
CREATE POLICY tenants_platform_update ON tenants
    FOR UPDATE USING (
      COALESCE(current_setting('app.platform_review', true), '') = '1'
      AND EXISTS (
        SELECT 1 FROM platform_memberships pm
        WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
          AND pm.status = 'active'
          AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
    )) WITH CHECK (
      COALESCE(current_setting('app.platform_review', true), '') = '1'
      AND EXISTS (
        SELECT 1 FROM platform_memberships pm
        WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
          AND pm.status = 'active'
          AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
    ));

DROP POLICY IF EXISTS tenants_owner_resubmit ON tenants;
-- USING governs row access (including SELECT ... FOR UPDATE, which PostgreSQL
-- evaluates against UPDATE policies). It is intentionally aligned with
-- tenants_member_read: the active owner may access their own restricted
-- tenant. Whether the latest platform review was actually a change request is
-- a business rule enforced in ResubmitTenantApplication (422 validation);
-- duplicating it in the policy made rejected tenants unreachable and turned
-- the documented 422 into a 404 on the locked read.
CREATE POLICY tenants_owner_resubmit ON tenants
    FOR UPDATE USING (
        id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND owner_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND status = 'restricted'
        AND EXISTS (
            SELECT 1 FROM tenant_memberships tm
            WHERE tm.tenant_id = tenants.id
              AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
              AND tm.role_key = 'owner' AND tm.status = 'active'
        )
    ) WITH CHECK (
        id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND owner_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND status = 'pending_review'
        AND EXISTS (
            SELECT 1 FROM tenant_memberships tm
            WHERE tm.tenant_id = tenants.id
              AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
              AND tm.role_key = 'owner' AND tm.status = 'active'
        )
    );

DROP POLICY IF EXISTS tenant_memberships_owner_bootstrap ON tenant_memberships;
CREATE POLICY tenant_memberships_owner_bootstrap ON tenant_memberships
    FOR INSERT WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND role_key = 'owner'
        AND status = 'active'
    );

ALTER TABLE legal_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_entities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope ON legal_entities;
DROP POLICY IF EXISTS legal_entity_member_read ON legal_entities;
DROP POLICY IF EXISTS legal_entity_owner_insert ON legal_entities;
DROP POLICY IF EXISTS legal_entity_owner_update ON legal_entities;
CREATE POLICY legal_entity_member_read ON legal_entities
    FOR SELECT USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = legal_entities.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.status = 'active')
    );
DROP POLICY IF EXISTS legal_entity_platform_read ON legal_entities;
DROP POLICY IF EXISTS legal_entity_platform_update ON legal_entities;
CREATE POLICY legal_entity_platform_read ON legal_entities
    FOR SELECT USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
                      AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
                      AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
    );
CREATE POLICY legal_entity_owner_insert ON legal_entities
    FOR INSERT WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = legal_entities.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.role_key = 'owner' AND tm.status = 'active')
    );
CREATE POLICY legal_entity_owner_update ON legal_entities
    FOR UPDATE USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND status = 'restricted'
        AND EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = legal_entities.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.role_key = 'owner' AND tm.status = 'active')
        AND EXISTS (SELECT 1 FROM tenant_onboarding_reviews r
                    WHERE r.tenant_id = legal_entities.tenant_id AND r.decision = 'request_changes'
                      AND (r.reviewed_at, r.id) = (
                          SELECT r2.reviewed_at, r2.id FROM tenant_onboarding_reviews r2
                          WHERE r2.tenant_id = legal_entities.tenant_id
                          ORDER BY r2.reviewed_at DESC, r2.id DESC LIMIT 1))
    ) WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND status = 'pending_review'
        AND EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = legal_entities.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.role_key = 'owner' AND tm.status = 'active')
    );
CREATE POLICY legal_entity_platform_update ON legal_entities
    FOR UPDATE USING (
      tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND COALESCE(current_setting('app.platform_review', true), '') = '1'
      AND EXISTS (
        SELECT 1 FROM platform_memberships pm
        WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
          AND pm.status = 'active'
          AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
    )) WITH CHECK (
      tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND COALESCE(current_setting('app.platform_review', true), '') = '1'
      AND EXISTS (
        SELECT 1 FROM platform_memberships pm
        WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
          AND pm.status = 'active'
          AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
      )
    );

ALTER TABLE tenant_onboarding_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_onboarding_submissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_onboarding_submission_read ON tenant_onboarding_submissions;
CREATE POLICY tenant_onboarding_submission_read ON tenant_onboarding_submissions
    FOR SELECT USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND (
            EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = tenant_onboarding_submissions.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.status = 'active')
            OR EXISTS (SELECT 1 FROM platform_memberships pm
                       WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                         AND pm.status = 'active'
                         AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
        )
    );
DROP POLICY IF EXISTS tenant_onboarding_submission_insert ON tenant_onboarding_submissions;
CREATE POLICY tenant_onboarding_submission_insert ON tenant_onboarding_submissions
    FOR INSERT WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND submitted_by = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = tenant_onboarding_submissions.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.role_key = 'owner' AND tm.status = 'active')
    );
DROP POLICY IF EXISTS tenant_onboarding_submission_platform_update ON tenant_onboarding_submissions;
CREATE POLICY tenant_onboarding_submission_platform_update ON tenant_onboarding_submissions
    FOR UPDATE USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND COALESCE(current_setting('app.platform_review', true), '') = '1'
        AND EXISTS (SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
    ) WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND COALESCE(current_setting('app.platform_review', true), '') = '1'
        AND EXISTS (SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
    );

ALTER TABLE tenant_onboarding_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_onboarding_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_onboarding_review_read ON tenant_onboarding_reviews;
CREATE POLICY tenant_onboarding_review_read ON tenant_onboarding_reviews
    FOR SELECT USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND (
            EXISTS (SELECT 1 FROM tenant_memberships tm
                    WHERE tm.tenant_id = tenant_onboarding_reviews.tenant_id
                      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND tm.status = 'active')
            OR EXISTS (SELECT 1 FROM platform_memberships pm
                       WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                         AND pm.status = 'active'
                         AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
        )
    );
DROP POLICY IF EXISTS tenant_onboarding_review_platform_insert ON tenant_onboarding_reviews;
CREATE POLICY tenant_onboarding_review_platform_insert ON tenant_onboarding_reviews
    FOR INSERT WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND COALESCE(current_setting('app.platform_review', true), '') = '1'
        AND reviewed_by = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
          AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
          AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP))
    );

ALTER TABLE tenant_onboarding_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_onboarding_idempotency FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_onboarding_idempotency_self ON tenant_onboarding_idempotency;
CREATE POLICY tenant_onboarding_idempotency_self ON tenant_onboarding_idempotency
    FOR ALL USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    ) WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    );

COMMIT;
