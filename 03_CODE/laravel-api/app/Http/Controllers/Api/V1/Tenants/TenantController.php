<?php

namespace App\Http\Controllers\Api\V1\Tenants;

use App\Actions\Tenancy\CreateTenantApplication;
use App\Actions\Tenancy\ListMyTenants;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Tenants\StoreTenantRequest;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Database\QueryException;

final class TenantController extends Controller
{
    public function index(Request $request, ListMyTenants $action): JsonResponse
    {
        return response()->json(['data' => $action->execute($request->user())]);
    }

    public function store(StoreTenantRequest $request, CreateTenantApplication $action): JsonResponse
    {
        try {
            $created = $action->execute($request->validated(), $request->user());
        } catch (QueryException $exception) {
            // RLS prevents the validation query from enumerating another tenant's slug.
            // The database unique constraint remains authoritative; translate only its
            // known slug collision into a safe conflict response instead of leaking SQL.
            $sqlState = (string) ($exception->errorInfo[0] ?? $exception->getCode());
            $message = $exception->getMessage();
            if ($sqlState === '23505' && str_contains($message, 'tenants_country_code_tenant_slug_unique')) {
                return response()->json([
                    'error' => [
                        'code' => 'tenant_slug_unavailable',
                        'message' => 'This shop address is already in use. Choose another address.',
                    ],
                ], 409);
            }
            throw $exception;
        }

        return response()->json([
            'data' => [
                'tenant' => [
                    'id' => $created['tenant']->getKey(),
                    'slug' => $created['tenant']->tenant_slug,
                    'display_name' => $created['tenant']->display_name,
                    'country_code' => $created['tenant']->country_code,
                    'status' => $created['tenant']->status,
                ],
                'membership' => ['id' => $created['membership']->getKey(), 'role' => $created['membership']->role_key],
                'legal_entity' => ['id' => $created['legal_entity']->getKey(), 'base_currency' => $created['legal_entity']->base_currency],
                'initial_branch' => ['id' => $created['branch']->getKey(), 'name' => $created['branch']->name],
                'default_stock_location' => ['id' => $created['stock_location']->getKey(), 'code' => $created['stock_location']->location_code],
                'onboarding' => ['submission_id' => $created['submission']->getKey(), 'status' => $created['submission']->status],
            ],
        ], $created['idempotent_replay'] ? 200 : 201);
    }
}
