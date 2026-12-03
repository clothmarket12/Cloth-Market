<?php

namespace Tests\Feature;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Tests\TestCase;

class ProductAuthorizationApiTest extends TestCase
{
    use DatabaseTransactions;

    public function test_member_without_catalogue_permission_cannot_list_or_create_products(): void
    {
        $user = User::query()->create([
            'name' => 'Restricted member', 'email' => 'restricted-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $user->markEmailAsVerified();
        $tenant = Tenant::query()->create([
            'country_code' => 'PK', 'tenant_slug' => 'restricted-'.Str::lower(Str::random(12)),
            'display_name' => 'Restricted tenant', 'status' => 'active',
        ]);
        TenantMembership::query()->create([
            'tenant_id' => $tenant->id, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'member',
        ]);
        $token = $user->createToken('restricted-test')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenant->id];

        $this->withHeaders($headers)->getJson('/api/v1/products')
            ->assertForbidden()->assertJsonPath('error.code', 'forbidden');
        $this->withHeaders($headers)->postJson('/api/v1/products', [
            'style_code' => 'DENY-1', 'name' => 'Must not be created',
        ])->assertForbidden()->assertJsonPath('error.code', 'forbidden');
    }
}
