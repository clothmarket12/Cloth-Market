<?php

namespace Tests\Feature;

use App\Models\Branch;
use App\Models\LegalEntity;
use App\Models\PlatformMembership;
use App\Models\StockLocation;
use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class TenantOnboardingApiTest extends TestCase
{
    use DatabaseTransactions;

    private function verifiedUser(string $prefix = 'tenant-owner'): User
    {
        $user = User::query()->create([
            'name' => 'Verified '.$prefix,
            'email' => $prefix.'-'.Str::uuid().'@example.test',
            'password' => 'VeryStrongPassword123',
        ]);
        $user->markEmailAsVerified();
        return $user;
    }

    private function tenantPayload(): array
    {
        return [
            'country_code' => 'PK',
            'tenant_slug' => 'clothhub-'.Str::lower(Str::random(12)),
            'display_name' => 'Sample Clothing Store',
            'legal_name' => 'Sample Clothing Store (Private) Limited',
            'business_type' => 'private_company',
            'registration_number' => 'REG-'.Str::upper(Str::random(8)),
            'tax_identifier' => null,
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
    }

    private function assertRlsContextCleared(): void
    {
        $settings = DB::selectOne("select
            coalesce(current_setting('app.user_id', true), '') as user_id,
            coalesce(current_setting('app.tenant_id', true), '') as tenant_id,
            coalesce(current_setting('app.active_country', true), '') as active_country,
            coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $settings->user_id);
        $this->assertSame('', $settings->tenant_id);
        $this->assertSame('', $settings->active_country);
        $this->assertSame('', $settings->platform_review);
    }

    public function test_verified_user_can_submit_a_tenant_application_with_initial_organization_and_idempotent_retry(): void
    {
        $user = $this->verifiedUser();
        $token = $user->createToken('merchant-app')->plainTextToken;
        $payload = $this->tenantPayload();
        $headers = ['Authorization' => 'Bearer '.$token, 'Idempotency-Key' => 'tenant-create-'.Str::random(12)];

        $created = $this->withHeaders($headers)->postJson('/api/v1/tenants', $payload)
            ->assertCreated()
            ->assertJsonPath('data.tenant.status', 'pending_review')
            ->assertJsonPath('data.membership.role', 'owner')
            ->assertJsonPath('data.onboarding.status', 'pending_review');
        $this->assertRlsContextCleared();

        $tenantId = $created->json('data.tenant.id');
        $this->assertDatabaseHas('tenants', ['id' => $tenantId, 'status' => 'pending_review', 'owner_user_id' => $user->id]);
        $this->assertDatabaseHas('tenant_memberships', ['tenant_id' => $tenantId, 'user_id' => $user->id, 'role_key' => 'owner']);
        $this->assertDatabaseHas('legal_entities', ['tenant_id' => $tenantId, 'is_primary' => true, 'base_currency' => 'PKR']);
        $this->assertDatabaseHas('branches', ['tenant_id' => $tenantId, 'is_default' => true]);
        $this->assertDatabaseHas('stock_locations', ['tenant_id' => $tenantId, 'location_code' => 'MAIN']);

        $replayed = $this->withHeaders($headers)->postJson('/api/v1/tenants', $payload)
            ->assertOk()->assertJsonPath('data.tenant.id', $tenantId);
        $this->assertSame($tenantId, $replayed->json('data.tenant.id'));
        $this->assertDatabaseCount('tenants', 1);

        $this->withToken($token)->getJson('/api/v1/me/tenants')
            ->assertOk()->assertJsonPath('data.0.tenant.status', 'pending_review')
            ->assertJsonPath('data.0.tenant.can_enter', false);
        $this->assertRlsContextCleared();
    }

    public function test_same_idempotency_key_with_different_payload_is_rejected(): void
    {
        $user = $this->verifiedUser();
        $token = $user->createToken('merchant-app')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'Idempotency-Key' => 'tenant-create-fixed-key'];
        $payload = $this->tenantPayload();
        $this->withHeaders($headers)->postJson('/api/v1/tenants', $payload)->assertCreated();
        $payload['display_name'] = 'Different Payload';
        $this->withHeaders($headers)->postJson('/api/v1/tenants', $payload)->assertUnprocessable();
    }

    public function test_only_platform_reviewer_can_approve_a_tenant_application(): void
    {
        $owner = $this->verifiedUser('owner');
        $ownerToken = $owner->createToken('owner-app')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$ownerToken, 'Idempotency-Key' => 'tenant-review-create-'.Str::random(10)];
        $created = $this->withHeaders($headers)->postJson('/api/v1/tenants', $this->tenantPayload())->assertCreated();
        $tenantId = $created->json('data.tenant.id');

        $this->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'approve',
        ])->assertUnauthorized();

        $reviewer = $this->verifiedUser('reviewer');
        PlatformMembership::query()->create([
            'user_id' => $reviewer->id,
            'role_key' => 'platform_tenant_verifier',
            'status' => 'active',
            'effective_from' => now()->subMinute(),
        ]);
        $reviewerToken = $reviewer->createToken('platform-review')->plainTextToken;

        $this->withToken($reviewerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'approve',
        ])->assertOk()->assertJsonPath('data.status', 'active');
        $this->assertRlsContextCleared();

        $this->assertDatabaseHas('tenants', ['id' => $tenantId, 'status' => 'active']);
        $this->assertDatabaseHas('legal_entities', ['tenant_id' => $tenantId, 'status' => 'active']);
    }

    public function test_tenant_creation_rejects_countries_not_enabled_on_this_data_plane(): void
    {
        $user = $this->verifiedUser();
        $token = $user->createToken('merchant-app')->plainTextToken;
        $payload = $this->tenantPayload();
        $payload['country_code'] = 'IN';
        $payload['registered_address']['country_code'] = 'IN';

        $this->withHeaders(['Authorization' => 'Bearer '.$token, 'Idempotency-Key' => 'tenant-create-country-1'])
            ->postJson('/api/v1/tenants', $payload)->assertUnprocessable();
    }

    public function test_owner_can_resubmit_only_after_change_request_and_retry_idempotently(): void
    {
        $owner = $this->verifiedUser('resubmission-owner');
        $ownerToken = $owner->createToken('owner-app')->plainTextToken;
        $payload = $this->tenantPayload();
        $created = $this->withHeaders([
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'initial-'.Str::random(12),
        ])->postJson('/api/v1/tenants', $payload)->assertCreated();
        $tenantId = $created->json('data.tenant.id');

        $reviewer = $this->verifiedUser('resubmission-reviewer');
        PlatformMembership::query()->create([
            'user_id' => $reviewer->id,
            'role_key' => 'platform_tenant_verifier',
            'status' => 'active',
            'effective_from' => now()->subMinute(),
        ]);
        $reviewerToken = $reviewer->createToken('review-app')->plainTextToken;
        $this->withToken($reviewerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'request_changes', 'notes' => 'Please correct the registered business name.',
        ])->assertOk()->assertJsonPath('data.status', 'restricted');

        $payload['legal_name'] = 'Corrected Sample Clothing Store';
        $payload['registered_address']['line1'] = '14 Main Market';
        $headers = [
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'resubmit-'.Str::random(12),
        ];
        $resubmitted = $this->withHeaders($headers)
            ->postJson('/api/v1/tenants/'.$tenantId.'/onboarding/resubmit', $payload)
            ->assertStatus(202)
            ->assertJsonPath('data.tenant_status', 'pending_review')
            ->assertJsonPath('data.submission_no', 2)
            ->assertJsonPath('data.submission_status', 'pending_review');
        $this->assertRlsContextCleared();

        $this->withHeaders($headers)
            ->postJson('/api/v1/tenants/'.$tenantId.'/onboarding/resubmit', $payload)
            ->assertOk()
            ->assertJsonPath('data.submission_id', $resubmitted->json('data.submission_id'))
            ->assertJsonPath('data.idempotent_replay', true);
        $this->assertRlsContextCleared();

        $this->assertDatabaseHas('tenants', ['id' => $tenantId, 'status' => 'pending_review']);
        $this->assertDatabaseHas('legal_entities', ['tenant_id' => $tenantId, 'legal_name' => 'Corrected Sample Clothing Store', 'status' => 'pending_review']);
        $this->assertDatabaseCount('tenant_onboarding_submissions', 2);
    }

    public function test_rejected_application_cannot_be_resubmitted(): void
    {
        $owner = $this->verifiedUser('rejected-owner');
        $ownerToken = $owner->createToken('owner-app')->plainTextToken;
        $created = $this->withHeaders([
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'rejected-create-'.Str::random(10),
        ])->postJson('/api/v1/tenants', $this->tenantPayload())->assertCreated();
        $tenantId = $created->json('data.tenant.id');

        $reviewer = $this->verifiedUser('reject-reviewer');
        PlatformMembership::query()->create([
            'user_id' => $reviewer->id,
            'role_key' => 'platform_tenant_verifier',
            'status' => 'active',
            'effective_from' => now()->subMinute(),
        ]);
        $reviewerToken = $reviewer->createToken('review-app')->plainTextToken;
        $this->withToken($reviewerToken)->postJson('/api/v1/platform/tenants/'.$tenantId.'/onboarding-review', [
            'decision' => 'reject', 'notes' => 'Registration could not be verified.',
        ])->assertOk();

        $payload = $this->tenantPayload();
        $payload['tenant_slug'] = $created->json('data.tenant.slug');
        $this->withHeaders([
            'Authorization' => 'Bearer '.$ownerToken,
            'Idempotency-Key' => 'rejected-resubmit-'.Str::random(10),
        ])->postJson('/api/v1/tenants/'.$tenantId.'/onboarding/resubmit', $payload)
            ->assertUnprocessable();
    }

}
