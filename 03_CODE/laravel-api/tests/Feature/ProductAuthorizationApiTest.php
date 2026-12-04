<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Tests\TestCase;

class ProductAuthorizationApiTest extends TestCase
{
    use DatabaseTransactions;

    public function test_member_without_catalogue_permission_cannot_list_or_create_products(): void
    {
        // User, tenant and non-owner membership are admin-seeded fixtures:
        // the runtime role can only insert owner memberships
        // (tenant_memberships_owner_bootstrap).
        $user = $this->seedUserAsAdmin([
            'name' => 'Restricted member', 'email' => 'restricted-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'restricted-'.Str::lower(Str::random(12)),
            'display_name' => 'Restricted tenant', 'status' => 'active',
        ]);
        $this->seedMembershipAsAdmin($tenantId, $user->id, 'member');
        $token = $user->createToken('restricted-test')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenantId];

        $this->withHeaders($headers)->getJson('/api/v1/products')
            ->assertForbidden()->assertJsonPath('error.code', 'forbidden');
        $this->withHeaders($headers)->postJson('/api/v1/products', [
            'style_code' => 'DENY-1', 'name' => 'Must not be created',
        ])->assertForbidden()->assertJsonPath('error.code', 'forbidden');
    }
}
