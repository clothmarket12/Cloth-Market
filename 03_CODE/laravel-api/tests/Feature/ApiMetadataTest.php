<?php

namespace Tests\Feature;

use Tests\TestCase;

class ApiMetadataTest extends TestCase
{
    public function test_metadata_identifies_current_and_supported_api_versions(): void
    {
        config(['clothhub.app_version' => '0.1.0-test', 'clothhub.build_id' => 'ci-test-build']);

        $this->getJson('/api/v1/meta')
            ->assertOk()
            ->assertJsonPath('service', 'clothhub-api')
            ->assertJsonPath('version', '0.1.0-test')
            ->assertJsonPath('build', 'ci-test-build')
            ->assertJsonPath('api.current', 'v1')
            ->assertJsonPath('api.supported.0', 'v1');
    }
}
