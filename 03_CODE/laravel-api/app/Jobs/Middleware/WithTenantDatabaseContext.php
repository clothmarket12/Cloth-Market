<?php

namespace App\Jobs\Middleware;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Support\Tenancy\TenantContext;
use Closure;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;
use RuntimeException;
use Throwable;

/**
 * Attach to every tenant-owned queued job. Uses transaction-local RLS context and
 * validates the originating active membership; never inherits HTTP worker state.
 */
final class WithTenantDatabaseContext
{
    public function __construct(
        private readonly string $tenantId,
        private readonly string $actorUserId,
    ) {}

    public function handle(object $job, Closure $next): mixed
    {
        if ($this->tenantId === '' || $this->actorUserId === '') {
            throw new RuntimeException('Tenant jobs require tenantId and actorUserId.');
        }

        $connection = DB::connection();
        $initialLevel = $connection->transactionLevel();
        $connection->beginTransaction();
        $tenantContext = app(TenantContext::class);

        try {
            // Clear any previous nested-transaction flags before establishing this job's identity.
            $connection->selectOne("select set_config('app.user_id', '', true)");
            $connection->selectOne("select set_config('app.tenant_id', '', true)");
            $connection->selectOne("select set_config('app.active_country', '', true)");
            $connection->selectOne("select set_config('app.platform_review', '', true)");
            // Establish both transaction-local selectors before any tenant-owned lookup.
            // The membership RLS policy currently keys on user_id; setting tenant_id as well
            // prevents future policies from observing a partially initialized context.
            $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));
            $connection->selectOne("select set_config('app.tenant_id', ?, true)", [$this->tenantId]);
            $connection->selectOne("select set_config('app.user_id', ?, true)", [$this->actorUserId]);
            $connection->selectOne("select set_config('app.active_country', ?, true)", [$activeCountry]);

            $membership = TenantMembership::query()
                ->where('tenant_id', $this->tenantId)
                ->where('user_id', $this->actorUserId)
                ->where('status', 'active')
                ->first();
            if ($membership === null) {
                throw new AuthorizationException('Queued job actor is no longer an active tenant member.');
            }

            $tenant = Tenant::query()->whereKey($this->tenantId)->where('status', 'active')->first();
            if ($tenant === null) {
                throw new AuthorizationException('Queued job tenant is inactive or unavailable.');
            }
            if (strtoupper((string) $tenant->country_code) !== $activeCountry) {
                throw new AuthorizationException('Queued job tenant belongs to a different country data plane.');
            }
            $tenantContext->set($tenant);

            $result = $next($job);
            $connection->selectOne("select set_config('app.tenant_id', '', true)");
            $connection->selectOne("select set_config('app.user_id', '', true)");
            $connection->selectOne("select set_config('app.active_country', '', true)");
            $connection->selectOne("select set_config('app.platform_review', '', true)");
            $connection->commit();
            return $result;
        } catch (Throwable $exception) {
            if ($connection->transactionLevel() > $initialLevel) {
                try {
                    while ($connection->transactionLevel() > $initialLevel) {
                        $connection->rollBack();
                    }
                } catch (Throwable $cleanupFailure) {
                    report($cleanupFailure);
                    DB::purge($connection->getName());
                }
            }
            throw $exception;
        } finally {
            $tenantContext->clear();
            if ($connection->transactionLevel() > $initialLevel) {
                try {
                    while ($connection->transactionLevel() > $initialLevel) {
                        $connection->rollBack();
                    }
                } catch (Throwable $cleanupFailure) {
                    report($cleanupFailure);
                    DB::purge($connection->getName());
                }
            }
        }
    }
}
