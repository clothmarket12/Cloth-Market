<?php

namespace Tests\Feature;

use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class SanctumUuidTokenTest extends TestCase
{
    use DatabaseTransactions;

    public function test_uuid_user_can_issue_use_and_revoke_a_scoped_bearer_token(): void
    {
        $user = User::query()->create([
            'name' => 'Test Owner', 'email' => 'uuid-owner@example.test', 'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'uuid-token-test', 'display_name' => 'UUID Token Test', 'status' => 'active',
        ]);
        $this->setRlsContext($tenantId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantId, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $this->clearRlsContext();

        $issued = $user->createToken('test-device', ['catalogue:read']);
        $this->assertSame($user->id, $issued->accessToken->tokenable_id);
        $this->assertSame(['catalogue:read'], $issued->accessToken->abilities);
        $this->assertSame('uuid', DB::getSchemaBuilder()->getColumnType('personal_access_tokens', 'tokenable_id'));

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.$issued->plainTextToken,
            'X-Tenant-ID' => $tenantId,
        ])->getJson('/api/v1/products');
        $response->assertOk();

        $create = $this->withHeaders([
            'Authorization' => 'Bearer '.$issued->plainTextToken,
            'X-Tenant-ID' => $tenantId,
        ])->postJson('/api/v1/products', [
            'style_code' => 'UUID-SKU-001',
            'name' => 'UUID Token Test Product',
            'description' => 'Created through the versioned API.',
        ]);
        $create->assertCreated()
            ->assertJsonPath('data.visibility', 'private')
            ->assertJsonPath('data.status', 'draft');

        $user->tokens()->whereKey($issued->accessToken->getKey())->delete();
        $this->assertDatabaseMissing('personal_access_tokens', ['id' => $issued->accessToken->getKey()]);
    }
}
