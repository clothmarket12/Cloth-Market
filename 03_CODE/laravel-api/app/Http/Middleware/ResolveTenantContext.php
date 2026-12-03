<?php

namespace App\Http\Middleware;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Support\Tenancy\TenantContext;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * Installs transaction-local PostgreSQL RLS context for the complete tenant API request.
 * The tenant header is only a selector; active membership is verified before tenant_id is set.
 */
final class ResolveTenantContext
{
    public function __construct(private readonly TenantContext $tenantContext) {}

    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();
        abort_unless($user, 401, 'Authentication required.');
        abort_unless($user->hasVerifiedEmail(), 403, 'Email verification is required before entering a tenant.');

        $requestedTenantId = (string) $request->header('X-Tenant-ID', '');
        abort_if($requestedTenantId === '', 400, 'X-Tenant-ID is required for tenant-scoped routes.');

        $connection = DB::connection();
        $initialTransactionLevel = $connection->transactionLevel();
        $startedTransaction = false;
        $connectionDiscarded = false;

        try {
            // set_config(..., true) is equivalent to SET LOCAL: it exists only in this transaction.
            // The request transaction makes the context valid for all downstream Eloquent queries.
            $connection->beginTransaction();
            $startedTransaction = true;
            $connection->selectOne("select set_config('app.user_id', '', true)");
            $connection->selectOne("select set_config('app.tenant_id', '', true)");
            $connection->selectOne("select set_config('app.active_country', '', true)");
            $connection->selectOne("select set_config('app.platform_review', '', true)");
            $connection->selectOne("select set_config('app.user_id', ?, true)", [(string) $user->getAuthIdentifier()]);

            $membership = TenantMembership::query()
                ->where('tenant_id', $requestedTenantId)
                ->where('user_id', $user->getAuthIdentifier())
                ->where('status', 'active')
                ->first();

            abort_unless($membership, 403, 'You are not an active member of this tenant.');

            $tenant = Tenant::query()->whereKey($requestedTenantId)->where('status', 'active')->first();
            abort_unless($tenant, 404, 'Tenant not found or inactive.');

            // Fail closed rather than accidentally serving an IN/BD tenant from the PK
            // development data plane. Multi-country routing needs a trusted control-plane
            // resolver and country-specific identity mapping; a client header is not routing.
            $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));
            abort_unless(
                strtoupper((string) $tenant->country_code) === $activeCountry,
                409,
                'Tenant country is not enabled on this data plane.'
            );

            $this->tenantContext->set($tenant);
            $connection->selectOne("select set_config('app.tenant_id', ?, true)", [(string) $tenant->getKey()]);

            $request->attributes->set('tenant', $tenant);
            $request->attributes->set('tenant_membership', $membership);

            $response = $next($request);
            // Explicit clear also protects nested test transactions from request-to-request reuse.
            $connection->selectOne("select set_config('app.tenant_id', '', true)");
            $connection->selectOne("select set_config('app.user_id', '', true)");
            $connection->selectOne("select set_config('app.active_country', '', true)");
            $connection->selectOne("select set_config('app.platform_review', '', true)");
            $connection->commit();
            $startedTransaction = false;
            return $response;
        } catch (Throwable $exception) {
            if ($startedTransaction && $connection->transactionLevel() > $initialTransactionLevel) {
                try {
                    $connection->rollBack();
                    $startedTransaction = false;
                } catch (Throwable $rollbackFailure) {
                    report($rollbackFailure);
                    $startedTransaction = false;
                    $connectionDiscarded = true;
                    DB::purge($connection->getName());
                }
            } elseif ($startedTransaction) {
                // An unexpected transaction-level change during commit is ambiguous; discard it.
                $startedTransaction = false;
                $connectionDiscarded = true;
                DB::purge($connection->getName());
            }
            throw $exception;
        } finally {
            $this->tenantContext->clear();
            // Transaction-local settings are cleared by commit/rollback. If the transaction
            // unexpectedly remains open, discard the connection rather than risk context leakage.
            if (!$connectionDiscarded && $connection->transactionLevel() > $initialTransactionLevel) {
                try {
                    while ($connection->transactionLevel() > $initialTransactionLevel) {
                        $connection->rollBack();
                    }
                } catch (Throwable $cleanupFailure) {
                    report($cleanupFailure);
                    $connectionDiscarded = true;
                    DB::purge($connection->getName());
                }
            }
        }
    }
}
