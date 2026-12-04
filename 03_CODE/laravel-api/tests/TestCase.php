<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

abstract class TestCase extends BaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // The array cache store persists across tests within one process,
        // so throttle:api counters would accumulate across the suite and
        // produce spurious 429s. Flush between tests for deterministic
        // isolation (the HealthEndpointTest rate-limit test registers its
        // own limiter inside the test, so it is unaffected).
        if (config('cache.default') === 'array') {
            app('cache')->flush();
        }
    }

    /** Tenant ids seeded through the admin connection (cleaned after the test). */
    protected array $adminSeededTenantIds = [];

    /** Tenant membership ids seeded through the admin connection. */
    protected array $adminSeededTenantMembershipIds = [];

    /** Legal entity ids seeded through the admin connection. */
    protected array $adminSeededLegalEntityIds = [];

    /** Platform membership ids seeded through the admin connection. */
    protected array $adminSeededPlatformMembershipIds = [];

    /** User ids seeded through the admin connection. */
    protected array $adminSeededUserIds = [];

    /** The admin connection captured at first seed time. */
    protected ?\Illuminate\Database\Connection $adminSeedConnection = null;

    /**
     * Seed fixture data through the admin/migration connection
     * (pgsql_migrations). The migration account is reserved for schema
     * setup and fixture administration (CLAUDE.md) — the restricted
     * clothhub_app runtime role stays the DEFAULT connection, so the
     * least-privilege proofs (RuntimeDatabaseRoleTest, verify_runtime_role
     * grants) are unaffected. The admin connection is NOT wrapped by the
     * DatabaseTransactions trait (only the default connection is), so
     * these rows COMMIT and are immediately visible to the runtime-role
     * session that exercises the API under RLS.
     */
    protected function seedAsAdmin(callable $seed): mixed
    {
        if ($this->adminSeedConnection === null) {
            $this->adminSeedConnection = DB::connection('pgsql_migrations');

            // Cleanup runs as a beforeApplicationDestroyed callback: it
            // executes BEFORE Laravel disconnects the database connections
            // during test teardown (and AFTER the DatabaseTransactions
            // rollback callback, which is registered earlier in setUp), so
            // the admin connection is still usable and runtime-created child
            // rows are already gone.
            $this->beforeApplicationDestroyed(function (): void {
                $this->cleanupAdminSeededFixtures();
            });
        }

        return $seed($this->adminSeedConnection);
    }

    /**
     * Insert a user through the admin connection and return a User model
     * instance bound to that committed row. Needed whenever another
     * admin-seeded row (tenant/platform membership) references the user:
     * rows on the runtime connection live inside the DatabaseTransactions
     * transaction and are invisible to the admin session, so the foreign
     * key would fail. The returned model is only a handle; auth loads the
     * committed row through the runtime connection.
     */
    protected function seedUserAsAdmin(array $attributes = []): \App\Models\User
    {
        $id = $attributes['id'] ?? (string) Str::uuid();
        $password = $attributes['password'] ?? 'test-password';
        $row = array_merge([
            'id' => $id,
            'name' => 'Seeded User',
            'email' => 'seed-'.Str::uuid().'@example.test',
            'email_verified_at' => now(),
            'created_at' => now(),
            'updated_at' => now(),
        ], $attributes);
        $row['password'] = bcrypt($password);
        if (! array_key_exists('id', $attributes)) {
            $row['id'] = $id;
        }

        $this->seedAsAdmin(fn ($admin) => $admin->table('users')->insert($row));
        $this->adminSeededUserIds[] = $row['id'];

        // setAttribute, not the constructor: id is guarded, so a constructor
        // fill would silently drop it and leave getKey() null.
        $user = new \App\Models\User([
            'name' => $row['name'],
            'email' => $row['email'],
        ]);
        $user->setAttribute('id', $row['id']);

        return $user;
    }

    /**
     * Insert a tenant_membership row through the admin connection. Needed
     * for non-owner roles: tenant_memberships_owner_bootstrap is the runtime
     * role's only INSERT policy and accepts role_key = 'owner' only, so any
     * other role fixture must be admin-seeded (fixture administration).
     * The referenced user must be admin-seeded via seedUserAsAdmin().
     */
    protected function seedMembershipAsAdmin(string $tenantId, string $userId, string $roleKey, string $status = 'active'): string
    {
        $id = (string) Str::uuid();
        $this->seedAsAdmin(fn ($admin) => $admin->table('tenant_memberships')->insert([
            'id' => $id,
            'tenant_id' => $tenantId,
            'user_id' => $userId,
            'status' => $status,
            'role_key' => $roleKey,
            'joined_at' => now(),
            'created_at' => now(),
            'updated_at' => now(),
        ]));
        $this->adminSeededTenantMembershipIds[] = $id;

        return $id;
    }

    /**
     * Insert a tenant row through the admin connection and register it for
     * tearDown cleanup. Defaults to an active PK tenant.
     */
    protected function seedTenantAsAdmin(array $attributes = []): string
    {
        $id = $attributes['id'] ?? (string) Str::uuid();
        $row = array_merge([
            'id' => $id,
            'country_code' => 'PK',
            'tenant_slug' => 'seed-'.Str::lower(Str::random(16)),
            'display_name' => 'Seeded Tenant',
            'status' => 'active',
            'created_at' => now(),
            'updated_at' => now(),
        ], $attributes);
        if (! array_key_exists('id', $attributes)) {
            $row['id'] = $id;
        }

        $this->seedAsAdmin(fn ($admin) => $admin->table('tenants')->insert($row));
        $this->adminSeededTenantIds[] = $row['id'];

        return $row['id'];
    }

    /**
     * Set the RLS context GUCs on the default connection (transaction-
     * local). Direct Eloquent/DB writes in tests run on the runtime role
     * without middleware, so tenant-scoped writes need app.tenant_id to
     * pass the tenant_scope policy; membership-based reads need
     * app.user_id.
     */
    protected function setRlsContext(?string $tenantId = null, ?string $userId = null): void
    {
        if ($tenantId !== null) {
            DB::statement('SELECT set_config('."'app.tenant_id'".', '.DB::getPdo()->quote($tenantId).', true)');
        }
        if ($userId !== null) {
            DB::statement('SELECT set_config('."'app.user_id'".', '.DB::getPdo()->quote($userId).', true)');
        }
    }

    /** Clear the RLS context GUCs set by setRlsContext(). */
    protected function clearRlsContext(): void
    {
        DB::statement("SELECT set_config('app.tenant_id', '', true)");
        DB::statement("SELECT set_config('app.user_id', '', true)");
    }

    /**
     * Insert a platform_tenant_verifier membership for a test user through
     * the admin connection. Platform memberships are deliberately not
     * writable by the runtime OR test role (reviewers are staff-provisioned
     * out of band), so fixture reviewers must be admin-seeded.
     */
    /**
     * Insert a legal_entities row through the admin connection. The runtime
     * policy legal_entity_owner_insert only allows inserts by the tenant
     * OWNER, so fixtures owned by other roles (or without an owner
     * membership) must be admin-seeded.
     */
    protected function seedLegalEntityAsAdmin(string $tenantId, array $attributes = []): string
    {
        $id = $attributes['id'] ?? (string) Str::uuid();
        $row = array_merge([
            'id' => $id,
            'tenant_id' => $tenantId,
            'entity_code' => 'PRIMARY',
            'legal_name' => 'Seeded Legal Entity',
            'business_type' => 'other',
            'country_code' => 'PK',
            'base_currency' => 'PKR',
            'registered_address' => json_encode(['country_code' => 'PK']),
            'is_primary' => true,
            'status' => 'active',
            'created_at' => now(),
            'updated_at' => now(),
        ], $attributes);
        if (! array_key_exists('id', $attributes)) {
            $row['id'] = $id;
        }
        if (is_array($row['registered_address'] ?? null)) {
            $row['registered_address'] = json_encode($row['registered_address']);
        }

        $this->seedAsAdmin(fn ($admin) => $admin->table('legal_entities')->insert($row));
        $this->adminSeededLegalEntityIds[] = $row['id'];

        return $row['id'];
    }

    protected function seedPlatformReviewerAsAdmin(string $userId): string
    {
        $id = (string) Str::uuid();
        $this->seedAsAdmin(fn ($admin) => $admin->table('platform_memberships')->insert([
            'id' => $id,
            'user_id' => $userId,
            'role_key' => 'platform_tenant_verifier',
            'status' => 'active',
            'effective_from' => now()->subMinute(),
            'created_at' => now(),
            'updated_at' => now(),
        ]));
        $this->adminSeededPlatformMembershipIds[] = $id;

        return $id;
    }

    /**
     * Remove admin-seeded rows in dependency order (memberships before
     * tenants, users last). Runs as a beforeApplicationDestroyed callback:
     * the DatabaseTransactions rollback (registered earlier in setUp) has
     * already removed API-created child rows on the default connection, and
     * the admin connection is still connected.
     */
    protected function cleanupAdminSeededFixtures(): void
    {
        if ($this->adminSeedConnection === null) {
            return;
        }

        foreach ($this->adminSeededPlatformMembershipIds as $id) {
            $this->adminSeedConnection->table('platform_memberships')->where('id', $id)->delete();
        }
        foreach ($this->adminSeededTenantMembershipIds as $id) {
            $this->adminSeedConnection->table('tenant_memberships')->where('id', $id)->delete();
        }
        foreach ($this->adminSeededLegalEntityIds as $id) {
            $this->adminSeedConnection->table('legal_entities')->where('id', $id)->delete();
        }
        foreach ($this->adminSeededTenantIds as $id) {
            $this->adminSeedConnection->table('tenants')->where('id', $id)->delete();
        }
        foreach ($this->adminSeededUserIds as $id) {
            $this->adminSeedConnection->table('users')->where('id', $id)->delete();
        }
    }
}
