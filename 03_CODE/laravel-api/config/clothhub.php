<?php

return [
    // The bootstrap currently hosts Pakistan only. Cross-country routing is intentionally
    // disabled until the control-plane/data-plane resolver is implemented and approved.
    'active_country' => strtoupper((string) env('CLOTHHUB_ACTIVE_COUNTRY', 'PK')),
    'terms_version' => env('CLOTHHUB_TERMS_VERSION', '2026-12-v1'),
    'country_currency' => ['PK' => 'PKR'],
    'auth' => [
        'api_token_expiration_days' => (int) env('API_TOKEN_EXPIRATION_DAYS', 30),
        'refresh_token_expiration_days' => (int) env('REFRESH_TOKEN_EXPIRATION_DAYS', 90),
        'verification_link_expiration_minutes' => (int) env('EMAIL_VERIFICATION_EXPIRATION_MINUTES', 60),
        'rate_limit_per_minute' => (int) env('AUTH_RATE_LIMIT_PER_MINUTE', 10),
    ],
    'app_version' => env('CLOTHHUB_APP_VERSION', '0.1.0-dev'),
    'build_id' => env('CLOTHHUB_BUILD_ID', 'local'),
    'api' => [
        'current_version' => 'v1',
        'supported_versions' => ['v1'],
        'default_rate_limit_per_minute' => (int) env('API_RATE_LIMIT_PER_MINUTE', 120),
        'authenticated_rate_limit_per_minute' => (int) env('API_AUTH_RATE_LIMIT_PER_MINUTE', 240),
    ],
];
