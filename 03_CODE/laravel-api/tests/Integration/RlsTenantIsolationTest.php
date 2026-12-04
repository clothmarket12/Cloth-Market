<?php

namespace Tests\Integration;

use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/** Requires PostgreSQL, RLS policies, and database/tests/ci_create_rls_test_role.sql. */
class RlsTenantIsolationTest extends TestCase
{
    public function test_least_privilege_role_cannot_cross_tenant_boundaries_or_write_without_context(): void
    {
        $expected = (string) env('CLOTHHUB_EXPECTED_DB_ROLE', 'clothhub_app');
        $db = DB::connection('pgsql');
        $tenantA = (string) Str::uuid(); $tenantB = (string) Str::uuid();
        $userA = (string) Str::uuid(); $productA = (string) Str::uuid(); $productB = (string) Str::uuid();

        // Tenant rows are admin-seeded (fixture administration): the runtime
        // role's only tenant INSERT path is tenants_self_create, which
        // requires the onboarding shape. Everything else is seeded on the
        // runtime-role connection with the RLS GUC context set per tenant,
        // then the context is cleared so the no-context isolation assertions
        // below run with empty GUCs.
        $this->seedTenantAsAdmin(['id' => $tenantA, 'country_code' => 'PK', 'tenant_slug' => 'rls-a-'.substr($tenantA, 0, 8), 'display_name' => 'RLS A', 'status' => 'active']);
        $this->seedTenantAsAdmin(['id' => $tenantB, 'country_code' => 'PK', 'tenant_slug' => 'rls-b-'.substr($tenantB, 0, 8), 'display_name' => 'RLS B', 'status' => 'active']);

        $db->beginTransaction();
        try {
            $db->table('users')->insert([
                'id' => $userA,
                'name' => 'RLS Test User',
                'email' => 'rls-'.substr($userA, 0, 12).'@example.test',
                'password' => password_hash('non-production-test-password', PASSWORD_BCRYPT),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $this->setRlsContext($tenantA, $userA);
            $db->table('tenant_memberships')->insert([
                'id' => (string) Str::uuid(), 'tenant_id' => $tenantA, 'user_id' => $userA, 'status' => 'active', 'role_key' => 'owner',
            ]);
            $db->table('products')->insert([
                ['id' => $productA, 'tenant_id' => $tenantA, 'style_code' => 'A-1', 'name' => 'Tenant A', 'product_status' => 'active', 'visibility' => 'private'],
            ]);
            $outboxA = (string) Str::uuid();
            $db->table('outbox_messages')->insert([
                ['id'=>$outboxA,'tenant_id'=>$tenantA,'event_type'=>'test.private','payload'=>'{"marker":"tenant-a"}','status'=>'pending','attempts'=>0,'available_at'=>now(),'created_at'=>now(),'updated_at'=>now()],
            ]);
            $this->setRlsContext($tenantB, $userA);
            $db->table('products')->insert([
                ['id' => $productB, 'tenant_id' => $tenantB, 'style_code' => 'B-1', 'name' => 'Tenant B', 'product_status' => 'active', 'visibility' => 'private'],
            ]);
            $outboxB = (string) Str::uuid();
            $db->table('outbox_messages')->insert([
                ['id'=>$outboxB,'tenant_id'=>$tenantB,'event_type'=>'test.private','payload'=>'{"marker":"tenant-b"}','status'=>'pending','attempts'=>0,'available_at'=>now(),'created_at'=>now(),'updated_at'=>now()],
            ]);
            $this->clearRlsContext();

            $db->statement('SET LOCAL ROLE clothhub_test_app');
            $this->assertSame('clothhub_test_app', $db->selectOne('select current_user as name')->name);
            $this->assertFalse((bool) $db->selectOne("select rolsuper or rolbypassrls as privileged from pg_roles where rolname=current_user")->privileged);

            // No tenant context: tenant rows are invisible; insert is rejected.
            $this->assertSame(0, $db->table('products')->count());
            $db->statement('SAVEPOINT no_context_insert');
            try {
                $db->table('products')->insert([
                    'id' => (string) Str::uuid(), 'tenant_id' => $tenantA, 'style_code' => 'NO-CONTEXT',
                    'name' => 'Must reject', 'product_status' => 'active', 'visibility' => 'private',
                ]);
                $this->fail('RLS allowed a write without tenant context.');
            } catch (QueryException) {
                $db->statement('ROLLBACK TO SAVEPOINT no_context_insert');
            }

            $db->selectOne("select set_config('app.user_id', ?, true)", [$userA]);
            $db->selectOne("select set_config('app.tenant_id', ?, true)", [$tenantA]);
            $this->assertSame([$productA], $db->table('products')->orderBy('id')->pluck('id')->all());
            $this->assertSame([$tenantA], $db->table('tenants')->pluck('id')->all());
            $this->assertSame([$outboxA], $db->table('outbox_messages')->orderBy('id')->pluck('id')->all(), 'Outbox payloads must be isolated by tenant RLS.');
            $db->statement('SAVEPOINT cross_tenant_outbox_insert');
            try {
                $db->table('outbox_messages')->insert([
                    'id'=>(string) Str::uuid(),'tenant_id'=>$tenantB,'event_type'=>'test.forbidden',
                    'payload'=>'{}','status'=>'pending','attempts'=>0,'available_at'=>now(),'created_at'=>now(),'updated_at'=>now(),
                ]);
                $this->fail('RLS allowed a cross-tenant outbox insert.');
            } catch (QueryException) {
                $db->statement('ROLLBACK TO SAVEPOINT cross_tenant_outbox_insert');
            }
            $db->table('products')->insert([
                'id' => (string) Str::uuid(), 'tenant_id' => $tenantA, 'style_code' => 'A-2',
                'name' => 'Tenant A allowed write', 'product_status' => 'active', 'visibility' => 'private',
            ]);
            $this->assertSame(2, $db->table('products')->count());

            $db->statement('SAVEPOINT cross_tenant_insert');
            try {
                $db->table('products')->insert([
                    'id' => (string) Str::uuid(), 'tenant_id' => $tenantB, 'style_code' => 'CROSS-TENANT',
                    'name' => 'Must reject', 'product_status' => 'active', 'visibility' => 'private',
                ]);
                $this->fail('RLS allowed a cross-tenant insert.');
            } catch (QueryException) {
                $db->statement('ROLLBACK TO SAVEPOINT cross_tenant_insert');
            }
        } finally {
            $db->rollBack(); // Rolls back role switch and all SET LOCAL settings.
        }
        $this->assertSame($expected, $db->selectOne('select current_user as name')->name);
        $this->assertSame('', $db->selectOne("select coalesce(current_setting('app.tenant_id', true), '') as value")->value);
    }
}
