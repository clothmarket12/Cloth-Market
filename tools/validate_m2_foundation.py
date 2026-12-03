#!/usr/bin/env python3
"""Static contract checks for M2 identity, tenancy and onboarding. Not a PostgreSQL runtime test."""
from pathlib import Path
import json
ROOT = Path(__file__).resolve().parents[1]
API = ROOT / '03_CODE/laravel-api'

def need(path: str, markers: list[str]):
    p = API / path
    assert p.is_file(), f'Missing {path}'
    content = p.read_text()
    for marker in markers:
        assert marker in content, f'{path} missing {marker!r}'

need('routes/api.php', [
    'api.v1.auth.register','api.v1.auth.token','api.v1.auth.verify-email',
    'api.v1.tenants.store','api.v1.me.tenants','api.v1.platform.tenants.onboarding-review',
    'api.v1.tenants.onboarding.resubmit','auth:sanctum','identity.verified',
])
need('app/Actions/Tenancy/CreateTenantApplication.php', [
    'pg_advisory_xact_lock','tenant_creation_idempotency','pending_review','owner',
])
need('app/Actions/Tenancy/ReviewTenantApplication.php', [
    'platform_tenant_verifier','app.platform_review','request_changes','rejected','hasVerifiedEmail','activeCountry',
    "set_config('app.platform_review', '', true)",
])
need('app/Actions/Tenancy/ResubmitTenantApplication.php', [
    'TenantOnboardingIdempotency','request_changes','tenant_slug','pending_review','restriction_reason remains visible',
    'pg_advisory_xact_lock','idempotent_replay',
])
need('app/Http/Middleware/ResolveTenantContext.php', [
    'hasVerifiedEmail','activeCountry','TenantMembership','set_config',
    "set_config('app.active_country', '', true)", "set_config('app.platform_review', '', true)",
])
need('app/Jobs/Middleware/WithTenantDatabaseContext.php', [
    'activeCountry','different country data plane', "set_config('app.platform_review', '', true)",
])
need('app/Actions/Tenancy/CreateTenantApplication.php', [
    'clearDatabaseContext','tenant_creation_idempotency','read_only',
])
need('app/Actions/Tenancy/ListMyTenants.php', [
    'activeCountry','whereHas', "set_config('app.user_id', '', true)",
])
need('database/reference/rls_m2_identity_tenant_policies.sql', [
    'tenants_self_create','tenants_platform_read','tenants_platform_update',
    'tenants_owner_resubmit','legal_entity_platform_read','tenant_onboarding_idempotency_self',
    "pm.effective_from <= CURRENT_TIMESTAMP","pm.effective_to > CURRENT_TIMESTAMP",
])
need('database/reference/grant_runtime_role.sql', [
    'tenant_onboarding_idempotency','platform_memberships','tenant_onboarding_reviews',
])
need('database/tests/verify_runtime_role_grants.sql', ['tenant_onboarding_idempotency'])
need('database/migrations/2026_12_03_000010_create_tenant_onboarding_resubmission.php', [
    'tenant_onboarding_idempotency','clothhub_guard_legal_entity_status','trg_legal_entity_status_guard','clothhub_guard_tenant_review_fields','trg_tenants_review_fields_guard',
    'clothhub_guard_onboarding_submission_update','trg_onboarding_submission_update_guard',
])
need('tests/Feature/TenantOnboardingApiTest.php', [
    'test_verified_user_can_submit_a_tenant_application',
    'test_only_platform_reviewer_can_approve_a_tenant_application',
    'test_owner_can_resubmit_only_after_change_request_and_retry_idempotently',
    'test_rejected_application_cannot_be_resubmitted',
])
need('tests/Feature/TenantApiLeastPrivilegeTest.php', [
    'test_tenant_onboarding_and_platform_review_work_under_the_restricted_rls_role',
    'test_tenant_slug_unique_constraint_returns_a_safe_conflict_under_rls',
    'SET LOCAL ROLE clothhub_test_app', 'RESET ROLE',
])
need('tests/Integration/TenantJobContextTest.php', ['test_job_middleware_rejects_tenant_from_another_country_plane'])
need('tests/Feature/TenantContextLifecycleTest.php', ['platform_review','active_country'])

contract=json.loads((API/'openapi/clothhub_api_v1.json').read_text())
for path in ['/auth/register','/auth/token','/me/tenants','/tenants','/tenants/{tenant}/onboarding/resubmit','/platform/tenants/{tenant}/onboarding-review']:
    assert path in contract['paths'], f'OpenAPI missing M2 path {path}'
assert 'TenantApplicationRequest' in contract['components']['schemas']
assert 'TenantApplicationResubmissionRequest' in contract['components']['schemas']

negative=(API/'database/tests/tenant_onboarding_negative.sql').read_text()
for marker in ['platform reviewer cannot rewrite tenant profile','platform reviewer cannot rewrite legal entity profile','immutable submission snapshot','rejected application cannot be reopened']:
    assert marker in negative, f'M2 negative SQL missing {marker!r}'

policy=(API/'database/reference/rls_m2_identity_tenant_policies.sql').read_text()
for marker in ["COALESCE(current_setting('app.platform_review', true), '') = '1'", 'tenants_owner_resubmit', 'legal_entity_platform_update']:
    assert marker in policy, f'M2 RLS policy missing {marker!r}'

workflow=(ROOT/'.github/workflows/m0-foundation.yml').read_text()
assert 'validate_sql_lexical.py' in workflow, 'SQL lexical check must run in CI'
assert 'validate_m2_foundation.py' in workflow, 'M2 static validator must run in CI'
assert 'tenant_onboarding_negative.sql' in workflow, 'M2 tenant onboarding SQL negative tests must run in PostgreSQL CI'
print('PASS: M2 auth/tenant/onboarding routes, RLS, grants, schema, OpenAPI and test contracts are present')
print('NOTE: static validation only; execute Composer/PHPUnit/PostgreSQL CI before closing M0/M1/M2')
