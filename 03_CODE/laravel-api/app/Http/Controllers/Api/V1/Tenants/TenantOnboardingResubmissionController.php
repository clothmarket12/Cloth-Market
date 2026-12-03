<?php

namespace App\Http\Controllers\Api\V1\Tenants;

use App\Actions\Tenancy\ResubmitTenantApplication;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Tenants\ResubmitTenantApplicationRequest;
use Illuminate\Http\JsonResponse;

final class TenantOnboardingResubmissionController extends Controller
{
    public function __invoke(string $tenant, ResubmitTenantApplicationRequest $request, ResubmitTenantApplication $action): JsonResponse
    {
        $result = $action->execute($tenant, $request->validated(), $request->user());

        return response()->json(['data' => [
            'tenant_id' => $result['tenant']->getKey(),
            'tenant_status' => $result['tenant']->status,
            'submission_id' => $result['submission']->getKey(),
            'submission_no' => $result['submission']->submission_no,
            'submission_status' => $result['submission']->status,
            'idempotent_replay' => $result['idempotent_replay'],
        ]], $result['idempotent_replay'] ? 200 : 202);
    }
}
