<?php

namespace Tests\Feature;

use App\Models\Tenant;
use App\Support\Authorization\MembershipAuthorization;
use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class MembershipAuthorizationTest extends TestCase
{
    use DatabaseTransactions;

    public function test_catalogue_and_branch_permissions_are_explicit_and_fail_closed(): void
    {
        // The user, tenant, non-owner membership and legal entity are
        // admin-seeded fixtures: the runtime role can only insert owner
        // memberships (tenant_memberships_owner_bootstrap) and the owner
        // alone may create legal entities (legal_entity_owner_insert).
        // Branches and branch access stay on the runtime-role connection
        // with the RLS GUC context set (tenant_scope policy).
        $user = $this->seedUserAsAdmin([
            'name' => 'Cashier', 'email' => 'rbac-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'rbac-'.Str::lower(Str::random(10)),
            'display_name' => 'RBAC tenant', 'status' => 'active',
        ]);
        $tenant = new Tenant();
        $tenant->setAttribute('id', $tenantId);
        $membershipId = $this->seedMembershipAsAdmin($tenantId, $user->id, 'store_manager');
        $legalEntityId = $this->seedLegalEntityAsAdmin($tenantId, [
            'entity_code' => 'PRIMARY', 'legal_name' => 'RBAC Legal Entity',
            'business_type' => 'other', 'country_code' => 'PK', 'base_currency' => 'PKR',
            'registered_address' => ['country_code' => 'PK'], 'is_primary' => true, 'status' => 'active',
        ]);

        $this->setRlsContext($tenantId, $user->id);
        $context = app(TenantContext::class);
        $context->set($tenant);
        $branchId = (string) Str::uuid();
        DB::table('branches')->insert([
            'id' => $branchId, 'tenant_id' => $tenantId, 'legal_entity_id' => $legalEntityId,
            'branch_code' => 'RBAC-1', 'name' => 'RBAC branch', 'timezone' => 'Asia/Karachi',
            'status' => 'active', 'is_default' => true, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $auth = app(MembershipAuthorization::class);

        $this->assertTrue($auth->allows($user, 'catalogue.products.read'));
        $this->assertTrue($auth->allows($user, 'catalogue.products.create')); // Tenant-scoped catalogue permission.
        $this->assertFalse($auth->allows($user, 'pos.sales.create', $branchId));

        DB::table('membership_branch_access')->insert([
            'id' => (string) Str::uuid(), 'tenant_id' => $tenantId,
            'membership_id' => $membershipId, 'branch_id' => $branchId,
            'access_level' => 'read_only', 'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->assertTrue($auth->allows($user, 'reports.sales.read', $branchId));
        $this->assertFalse($auth->allows($user, 'pos.sales.create', $branchId), 'Read-only assignment must block branch writes.');

        DB::table('membership_branch_access')->where('tenant_id', $tenantId)
            ->where('membership_id', $membershipId)->where('branch_id', $branchId)
            ->update(['access_level' => 'operational']);
        $this->assertTrue($auth->allows($user, 'pos.sales.create', $branchId));
        $this->assertFalse($auth->allows($user, 'permission.does.not.exist'));
        $context->clear();
    }
}
