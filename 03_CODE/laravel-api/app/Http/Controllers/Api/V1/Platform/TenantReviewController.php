<?php

namespace App\Http\Controllers\Api\V1\Platform;

use App\Actions\Tenancy\ReviewTenantApplication;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Tenants\ReviewTenantApplicationRequest;
use Illuminate\Http\JsonResponse;

final class TenantReviewController extends Controller
{
    public function __invoke(ReviewTenantApplicationRequest $request, string $tenant, ReviewTenantApplication $action): JsonResponse
    {
        $record = $action->execute(
            $tenant,
            $request->user(),
            $request->validated('decision'),
            $request->validated('notes')
        );

        return response()->json(['data' => [
            'tenant_id' => $record->getKey(),
            'status' => $record->status,
            'verified_at' => $record->verified_at?->toISOString(),
        ]]);
    }
}
