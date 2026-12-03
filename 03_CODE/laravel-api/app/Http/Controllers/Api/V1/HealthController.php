<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Throwable;

final class HealthController extends Controller
{
    /** Liveness only: intentionally does not require database or external providers. */
    public function live(): JsonResponse
    {
        return response()->json([
            'status' => 'ok',
            'service' => 'clothhub-api',
            'api_version' => 'v1',
        ]);
    }

    /** Readiness: checks only the database dependency required by the API process. */
    public function ready(): JsonResponse
    {
        try {
            DB::connection()->selectOne('select 1');
        } catch (Throwable $exception) {
            report($exception);

            return response()->json([
                'status' => 'not_ready',
                'service' => 'clothhub-api',
                'dependencies' => ['database' => 'unavailable'],
            ], 503);
        }

        return response()->json([
            'status' => 'ready',
            'service' => 'clothhub-api',
            'dependencies' => ['database' => 'available'],
        ]);
    }

    public function meta(): JsonResponse
    {
        return response()->json([
            'service' => 'clothhub-api',
            'version' => (string) config('clothhub.app_version'),
            'build' => (string) config('clothhub.build_id'),
            'api' => [
                'current' => 'v1',
                'supported' => ['v1'],
            ],
        ]);
    }
}
