<?php

namespace Tests\Feature;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Tests\TestCase;

class TenantCountryGuardTest extends TestCase
{
    use DatabaseTransactions;

    public function test_non_active_country_tenant_is_rejected_by_single_country_data_plane(): void
    {
        config(['clothhub.active_country' => 'PK']);
        $user = User::query()->create([
            'name' => 'India member', 'email' => 'india-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $user->markEmailAsVerified();
        $tenant = Tenant::query()->create([
            'country_code' => 'IN', 'tenant_slug' => 'india-'.Str::lower(Str::random(12)),
            'display_name' => 'India tenant', 'status' => 'active',
        ]);
        TenantMembership::query()->create([
            'tenant_id' => $tenant->id, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $token = $user->createToken('india-test')->plainTextToken;

        $this->withHeaders([
            'Authorization' => 'Bearer '.$token,
            'X-Tenant-ID' => $tenant->id,
        ])->getJson('/api/v1/products')
          ->assertStatus(409)
          ->assertJsonPath('error.code', 'conflict');
    }
}
