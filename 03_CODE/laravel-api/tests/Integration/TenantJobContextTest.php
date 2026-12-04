<?php

namespace Tests\Integration;

use App\Jobs\Middleware\WithTenantDatabaseContext;
use App\Models\TenantMembership;
use App\Models\User;
use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** Requires the starter RLS policies and the non-owner test role provisioned by CI. */
class TenantJobContextTest extends TestCase
{
    use DatabaseTransactions;

    public function test_job_middleware_installs_and_clears_transaction_local_tenant_context(): void
    {
        $user = User::query()->create([
            'name' => 'Queue actor', 'email' => 'queue-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'queue-'.Str::lower(Str::random(10)),
            'display_name' => 'Queue tenant', 'status' => 'active',
        ]);
        $this->setRlsContext($tenantId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantId, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $this->clearRlsContext();
        DB::statement('SET LOCAL ROLE clothhub_test_app');
        DB::selectOne("select set_config('app.active_country', 'IN', true)");
        DB::selectOne("select set_config('app.platform_review', '1', true)");

        $middleware = new WithTenantDatabaseContext($tenantId, $user->id);
        $ran = $middleware->handle(new \stdClass(), function (): string {
            $this->assertNotNull(app(TenantContext::class)->id());
            $context = DB::selectOne("select current_setting('app.tenant_id', true) as tenant_id, current_setting('app.active_country', true) as active_country, current_setting('app.platform_review', true) as platform_review");
            $this->assertNotEmpty($context->tenant_id);
            // The stale IN flag set above is replaced by the current data
            // plane (config clothhub.active_country = PK), not left empty.
            $this->assertSame('PK', $context->active_country);
            $this->assertSame('', $context->platform_review);
            return 'done';
        });
        $this->assertSame('done', $ran);
        $after = DB::selectOne("select coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $after->tenant_id);
        $this->assertSame('', $after->user_id);
        $this->assertSame('', $after->active_country);
        $this->assertSame('', $after->platform_review);
        $this->assertNull(app(TenantContext::class)->id());
    }
    public function test_job_middleware_clears_transaction_local_context_after_job_exception(): void
    {
        $user = User::query()->create([
            'name' => 'Queue actor exception', 'email' => 'queue-ex-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'queue-ex-'.Str::lower(Str::random(10)),
            'display_name' => 'Queue exception tenant', 'status' => 'active',
        ]);
        $this->setRlsContext($tenantId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantId, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $this->clearRlsContext();
        DB::statement('SET LOCAL ROLE clothhub_test_app');

        try {
            (new WithTenantDatabaseContext($tenantId, $user->id))->handle(
                new \stdClass(),
                static function (): never { throw new \RuntimeException('simulated queue failure'); },
            );
            $this->fail('Expected simulated queue failure.');
        } catch (\RuntimeException $exception) {
            $this->assertSame('simulated queue failure', $exception->getMessage());
        }

        $after = DB::selectOne("select coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $after->tenant_id);
        $this->assertSame('', $after->user_id);
        $this->assertSame('', $after->active_country);
        $this->assertSame('', $after->platform_review);
        $this->assertNull(app(TenantContext::class)->id());
    }

    public function test_job_middleware_rejects_tenant_from_another_country_plane(): void
    {
        $user = User::query()->create([
            'name' => 'Foreign country queue actor', 'email' => 'queue-foreign-'.Str::uuid().'@example.test', 'password' => 'secret',
        ]);
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'IN', 'tenant_slug' => 'queue-in-'.Str::lower(Str::random(10)),
            'display_name' => 'India queue tenant', 'status' => 'active',
        ]);
        $this->setRlsContext($tenantId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantId, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $this->clearRlsContext();
        DB::statement('SET LOCAL ROLE clothhub_test_app');

        try {
            (new WithTenantDatabaseContext($tenantId, $user->id))->handle(new \stdClass(), static fn (): string => 'must-not-run');
            $this->fail('A PK data plane must reject an IN tenant job.');
        } catch (\Illuminate\Auth\Access\AuthorizationException $exception) {
            $this->assertStringContainsString('different country data plane', $exception->getMessage());
        }

        $after = DB::selectOne("select coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $after->tenant_id);
        $this->assertSame('', $after->user_id);
        $this->assertSame('', $after->active_country);
        $this->assertSame('', $after->platform_review);
    }

}
