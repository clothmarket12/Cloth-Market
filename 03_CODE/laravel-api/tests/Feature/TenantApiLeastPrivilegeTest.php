<?php

namespace Tests\Feature;

use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * End-to-end API proof under a non-owner/non-BYPASSRLS database role.
 * CI provisions clothhub_test_app before PHPUnit starts.
 */
class TenantApiLeastPrivilegeTest extends TestCase
{
    use DatabaseTransactions;

    public function test_tenant_api_reads_and_creates_products_under_the_rls_runtime_role(): void
    {
        $user = User::query()->create([
            'name' => 'Least Privilege Owner',
            'email' => 'least-privilege-'.Str::uuid().'@example.test',
            'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        // Tenant rows are admin-seeded (tenants_self_create is the runtime
        // role's only INSERT path and requires the onboarding shape); the
        // membership is written on the runtime-role connection with the RLS
        // GUC context set so the owner-bootstrap policy passes.
        $tenantAId = $this->seedTenantAsAdmin([
            'country_code' => 'PK',
            'tenant_slug' => 'least-priv-'.Str::lower(Str::random(12)),
            'display_name' => 'Least Privilege Tenant',
            'status' => 'active',
        ]);
        $tenantBId = $this->seedTenantAsAdmin([
            'country_code' => 'PK',
            'tenant_slug' => 'least-priv-b-'.Str::lower(Str::random(12)),
            'display_name' => 'Other Tenant',
            'status' => 'active',
        ]);
        $this->setRlsContext($tenantAId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantAId,
            'user_id' => $user->id,
            'status' => 'active',
            'role_key' => 'owner',
        ]);
        $this->clearRlsContext();
        $plainTextToken = $user->createToken('least-privilege-device')->plainTextToken;

        // Fixture creation is complete. All requests below now execute as a real RLS role.
        DB::statement('SET LOCAL ROLE clothhub_test_app');
        $role = DB::selectOne('select current_user as role_name, r.rolsuper, r.rolbypassrls from pg_roles r where r.rolname = current_user');
        $this->assertSame('clothhub_test_app', $role->role_name);
        $this->assertFalse((bool) $role->rolsuper);
        $this->assertFalse((bool) $role->rolbypassrls);

        $headers = [
            'Authorization' => 'Bearer '.$plainTextToken,
            'X-Tenant-ID' => $tenantAId,
        ];

        $this->withHeaders($headers)
            ->getJson('/api/v1/products')
            ->assertOk();

        $this->withHeaders($headers)
            ->postJson('/api/v1/products', [
                'style_code' => 'LP-'.Str::upper(Str::random(10)),
                'name' => 'Least Privilege Product',
            ])
            ->assertCreated()
            ->assertJsonPath('data.visibility', 'private')
            ->assertJsonPath('data.status', 'draft');

        $this->withHeaders([
            'Authorization' => 'Bearer '.$plainTextToken,
            'X-Tenant-ID' => $tenantBId,
        ])->getJson('/api/v1/products')
            ->assertForbidden()
            ->assertJsonPath('error.code', 'forbidden');

        $context = DB::selectOne("select coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.tenant_id', true), '') as tenant_id");
        $this->assertSame('', $context->user_id);
        $this->assertSame('', $context->tenant_id);
    }

    public function test_tenant_onboarding_and_platform_review_work_under_the_restricted_rls_role(): void
    {
        $owner = User::query()->create([
            'name' => 'M2 Least Privilege Owner',
            'email' => 'm2-owner-'.Str::uuid().'@example.test',
            'password' => 'test-password',
        ]);
        $owner->markEmailAsVerified();
        $ownerToken = $owner->createToken('m2-owner-device')->plainTextToken;

        // Platform memberships are deliberately not writable by the runtime
        // or test role (staff-provisioned out of band), so fixture reviewers
        // are admin-seeded (fixture administration, CLAUDE.md). The reviewer
        // user is admin-seeded too: the admin session cannot see the
        // uncommitted runtime-transaction user row the membership references.
        $reviewer = $this->seedUserAsAdmin([
            'name' => 'M2 Least Privilege Reviewer',
            'email' => 'm2-reviewer-'.Str::uuid().'@example.test',
            'password' => 'test-password',
        ]);
        $this->seedPlatformReviewerAsAdmin($reviewer->id);
        $reviewerToken = $reviewer->createToken('m2-reviewer-device')->plainTextToken;

        DB::statement('SET LOCAL ROLE clothhub_test_app');
        $role = DB::selectOne('select current_user as role_name, r.rolsuper, r.rolbypassrls from pg_roles r where r.rolname = current_user');
        $this->assertSame('clothhub_test_app', $role->role_name);
        $this->assertFalse((bool) $role->rolsuper);
        $this->assertFalse((bool) $role->rolbypassrls);

        $tenantSlug = 'm2-lp-'.Str::lower(Str::random(10));
        $payload = [
            'country_code' => 'PK',
            'tenant_slug' => $tenantSlug,
            'display_name' => 'M2 Least Privilege Shop',
            'legal_name' => 'M2 Least Privilege Shop',
            'business_type' => 'sole_proprietorship',
            'primary_currency' => 'PKR',
            'timezone' => 'Asia/Karachi',
            'phone_e164' => '+923001234567',
            'registered_address' => [
                'line1' => '12 Main Market', 'city' => 'Lahore', 'province' => 'Punjab',
                'postal_code' => '54000', 'country_code' => 'PK',
            ],
            'initial_branch' => ['code' => 'MAIN', 'name' => 'Main Store'],
            'terms_accepted' => true,
        ];

        $created = $this->withHeaders([
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'm2-least-priv-'.Str::random(12),
        ])->postJson('/api/v1/tenants', $payload)
            ->assertCreated()
            ->assertJsonPath('data.tenant.status', 'pending_review');
        $tenantId = $created->json('data.tenant.id');

        // A verified tenant owner is not a platform reviewer.
        $this->withToken($ownerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'approve',
        ])->assertForbidden();

        // forgetGuards(): the auth manager caches the resolved guard and its
        // user across calls in one test method, so each actor switch below
        // resets the guard before the next request.
        Auth::forgetGuards();
        $this->withToken($reviewerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'request_changes', 'notes' => 'Please clarify the business registration details.',
        ])->assertOk()->assertJsonPath('data.status', 'restricted');

        Auth::forgetGuards();
        $resubmission = $this->withHeaders([
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'm2-least-priv-resubmit-'.Str::random(12),
        ])->postJson('/api/v1/tenants/'.$tenantId.'/onboarding/resubmit', $payload)
            ->assertStatus(202)
            ->assertJsonPath('data.tenant_status', 'pending_review')
            ->assertJsonPath('data.submission_no', 2);

        Auth::forgetGuards();
        $this->withToken($reviewerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'approve',
        ])->assertOk()->assertJsonPath('data.status', 'active');

        $context = DB::selectOne("select coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $context->user_id);
        $this->assertSame('', $context->tenant_id);
        $this->assertSame('', $context->active_country);
        $this->assertSame('', $context->platform_review);

        // Prove request context cleanup first, then verify the approve decision
        // really persisted. RLS intentionally hides tenant rows when no context
        // is set, so re-establish the reviewer's GUC context (platform_read
        // policy) for the assertions below.
        DB::statement('RESET ROLE');
        $this->setRlsContext($tenantId, $reviewer->id);
        $this->assertDatabaseHas('tenants', ['id' => $tenantId, 'status' => 'active']);
        $this->assertDatabaseHas('legal_entities', ['tenant_id' => $tenantId, 'status' => 'active']);
        $this->clearRlsContext();
    }

    public function test_tenant_slug_unique_constraint_returns_a_safe_conflict_under_rls(): void
    {
        $slug = 'm2-collision-'.Str::lower(Str::random(8));
        $first = User::query()->create([
            'name' => 'First Owner', 'email' => 'slug-one-'.Str::uuid().'@example.test', 'password' => 'test-password',
        ]);
        $first->markEmailAsVerified();
        // Admin-seed the occupied slug (fixture administration). No membership
        // is granted to the second owner; the unique constraint is the backstop
        // regardless of RLS visibility.
        $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => $slug, 'display_name' => 'Occupied Slug', 'status' => 'draft',
        ]);
        $second = User::query()->create([
            'name' => 'Second Owner', 'email' => 'slug-two-'.Str::uuid().'@example.test', 'password' => 'test-password',
        ]);
        $second->markEmailAsVerified();
        $secondToken = $second->createToken('second-owner')->plainTextToken;

        DB::statement('SET LOCAL ROLE clothhub_test_app');
        $payload = [
            'country_code' => 'PK', 'tenant_slug' => $slug, 'display_name' => 'Attempted Duplicate',
            'legal_name' => 'Attempted Duplicate', 'business_type' => 'sole_proprietorship',
            'primary_currency' => 'PKR', 'timezone' => 'Asia/Karachi', 'phone_e164' => '+923001234567',
            'registered_address' => ['line1' => '12 Main Market', 'city' => 'Lahore', 'country_code' => 'PK'],
            'initial_branch' => ['code' => 'MAIN', 'name' => 'Main Store'], 'terms_accepted' => true,
        ];
        $this->withHeaders([
            'Authorization' => 'Bearer '.$secondToken,
            'Idempotency-Key' => 'm2-duplicate-slug-'.Str::random(10),
        ])->postJson('/api/v1/tenants', $payload)
            ->assertStatus(409)
            ->assertJsonPath('error.code', 'tenant_slug_unavailable');
    }

}
