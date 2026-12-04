<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Route;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

class HealthEndpointTest extends TestCase
{
    public function test_health_is_liveness_only_and_returns_version_and_correlation_headers(): void
    {
        $requestId = '45f66cce-8359-40ac-9454-38f0f8f0a7b5';

        $response = $this->withHeader('X-Request-ID', $requestId)
            ->getJson('/api/v1/health');

        $response->assertOk()
            ->assertJsonPath('status', 'ok')
            ->assertJsonPath('service', 'clothhub-api')
            ->assertJsonPath('api_version', 'v1')
            ->assertHeader('X-Request-ID', $requestId)
            ->assertHeader('X-ClothHub-API-Version', 'v1');
        // Symfony appends ', private' to any cache-control that carries no
        // public/private/s-maxage directive (RFC 7234 private-by-default), so
        // the literal header is 'no-store, private'. Assert the no-store
        // DIRECTIVE — the actual liveness guarantee — not the exact string.
        $this->assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
    }

    public function test_liveness_does_not_open_a_database_connection(): void
    {
        // Any query fired during the request fails the test immediately —
        // liveness must perform zero DB I/O.
        DB::listen(function ($query): void {
            $this->fail('liveness endpoint opened a database connection: '.$query->sql);
        });

        // A matching SPA Origin would activate Sanctum's stateful session middleware
        // unless the health route explicitly excludes it. Liveness must still do no DB I/O.
        $this->withHeader('Origin', 'http://localhost:3000')
            ->getJson('/api/v1/health')->assertOk();
    }

    public function test_invalid_correlation_id_is_replaced_with_a_uuid(): void
    {
        $response = $this->withHeader('X-Request-ID', 'not-a-valid-id')->getJson('/api/v1/health');
        $response->assertOk();
        $this->assertTrue((bool) preg_match('/^[0-9a-f-]{36}$/', (string) $response->headers->get('X-Request-ID')));
    }

    public function test_api_validation_errors_use_the_clothhub_error_envelope(): void
    {
        Route::post('/api/v1/__test/validation-error', function () {
            throw ValidationException::withMessages(['name' => ['The name field is required.']]);
        });

        $this->postJson('/api/v1/__test/validation-error')
            ->assertUnprocessable()
            ->assertJsonPath('error.code', 'validation_failed')
            ->assertJsonPath('error.details.name.0', 'The name field is required.')
            ->assertJsonStructure(['error' => ['code', 'message', 'details'], 'meta' => ['request_id']]);
    }

    public function test_unknown_api_route_uses_standard_not_found_envelope(): void
    {
        $this->getJson('/api/v1/does-not-exist')
            ->assertNotFound()
            ->assertJsonPath('error.code', 'not_found')
            ->assertHeader('X-ClothHub-API-Version', 'v1')
            ->assertJsonStructure(['error' => ['code', 'message'], 'meta' => ['request_id']]);
    }

    public function test_unexpected_api_errors_do_not_leak_exception_messages(): void
    {
        Route::get('/api/v1/__test/server-error', function () {
            throw new \RuntimeException('private database password detail');
        });

        $this->getJson('/api/v1/__test/server-error')
            ->assertStatus(500)
            ->assertJsonPath('error.code', 'internal_error')
            ->assertDontSee('private database password detail')
            ->assertJsonStructure(['error' => ['code', 'message'], 'meta' => ['request_id']]);
    }

    public function test_unauthenticated_api_requests_use_the_standard_error_envelope(): void
    {
        $this->getJson('/api/v1/products')
            ->assertUnauthorized()
            ->assertJsonPath('error.code', 'unauthenticated');
    }

    public function test_api_rate_limit_returns_a_standard_429_envelope(): void
    {
        RateLimiter::for('api', fn () => Limit::perMinute(1)->by('m1-rate-limit-feature-test'));
        Route::middleware('throttle:api')->get('/api/v1/__test/rate-limit', fn () => response()->json(['status' => 'ok']));

        $this->getJson('/api/v1/__test/rate-limit')->assertOk();
        $this->getJson('/api/v1/__test/rate-limit')
            ->assertStatus(429)
            ->assertJsonPath('error.code', 'rate_limited')
            ->assertHeader('X-ClothHub-API-Version', 'v1');
    }
}
