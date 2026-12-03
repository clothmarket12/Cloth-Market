<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class ReadinessEndpointTest extends TestCase
{
    public function test_readiness_checks_the_primary_database_dependency(): void
    {
        DB::shouldReceive('connection')->once()->andReturn(new class {
            public function selectOne(string $query): object
            {
                return (object) ['result' => 1];
            }
        });

        $this->getJson('/api/v1/ready')
            ->assertOk()
            ->assertJsonPath('status', 'ready')
            ->assertJsonPath('dependencies.database', 'available');
    }

    public function test_readiness_returns_service_unavailable_when_database_is_down(): void
    {
        DB::shouldReceive('connection')->once()->andThrow(new \RuntimeException('private database detail'));

        $this->getJson('/api/v1/ready')
            ->assertStatus(503)
            ->assertJsonPath('status', 'not_ready')
            ->assertJsonPath('dependencies.database', 'unavailable')
            ->assertDontSee('private database detail');
    }
}
