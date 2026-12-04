<?php

namespace Tests\Feature;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;
use RuntimeException;

class TenantContextLifecycleTest extends TestCase
{
    use DatabaseTransactions;

    public function test_rls_context_is_visible_inside_request_and_cleared_after_success_and_exception(): void
    {
        $user = User::query()->create([
            'name' => 'Context Owner', 'email' => 'context-owner@example.test', 'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        $tenantId = $this->seedTenantAsAdmin([
            'country_code' => 'PK', 'tenant_slug' => 'context-test', 'display_name' => 'Context Test', 'status' => 'active',
        ]);
        $this->setRlsContext($tenantId, $user->id);
        TenantMembership::query()->create([
            'tenant_id' => $tenantId, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $this->clearRlsContext();
        $token = $user->createToken('context-test')->plainTextToken;
        // Simulate stale nested-transaction flags from an earlier request/action.
        DB::selectOne("select set_config('app.active_country', 'IN', true)");
        DB::selectOne("select set_config('app.platform_review', '1', true)");

        Route::middleware(['auth:sanctum', 'tenant.context'])->get('/__test/tenant-context', function () {
            return response()->json(DB::selectOne("select current_setting('app.user_id', true) as user_id, current_setting('app.tenant_id', true) as tenant_id, current_setting('app.active_country', true) as active_country, current_setting('app.platform_review', true) as platform_review"));
        });
        Route::middleware(['auth:sanctum', 'tenant.context'])->get('/__test/tenant-context-failure', function () {
            throw new RuntimeException('intentional middleware rollback test');
        });

        $this->withHeaders(['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenantId])
            ->getJson('/__test/tenant-context')
            ->assertOk()
            ->assertJson(['user_id' => $user->id, 'tenant_id' => $tenantId, 'active_country' => '', 'platform_review' => '']);

        $afterSuccess = DB::selectOne("select coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $afterSuccess->user_id);
        $this->assertSame('', $afterSuccess->tenant_id);
        $this->assertSame('', $afterSuccess->active_country);
        $this->assertSame('', $afterSuccess->platform_review);

        $this->withoutExceptionHandling();
        try {
            $this->withHeaders(['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenantId])
                ->getJson('/__test/tenant-context-failure');
            $this->fail('The test route should throw.');
        } catch (RuntimeException $exception) {
            $this->assertSame('intentional middleware rollback test', $exception->getMessage());
        }

        $afterFailure = DB::selectOne("select coalesce(current_setting('app.user_id', true), '') as user_id, coalesce(current_setting('app.tenant_id', true), '') as tenant_id, coalesce(current_setting('app.active_country', true), '') as active_country, coalesce(current_setting('app.platform_review', true), '') as platform_review");
        $this->assertSame('', $afterFailure->user_id);
        $this->assertSame('', $afterFailure->tenant_id);
        $this->assertSame('', $afterFailure->active_country);
        $this->assertSame('', $afterFailure->platform_review);
    }
}
