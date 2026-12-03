<?php

use App\Models\User;

return [
    'defaults' => ['guard' => env('AUTH_GUARD', 'web'), 'passwords' => env('AUTH_PASSWORD_BROKER', 'users')],
    'guards' => [
        'web' => ['driver' => 'session', 'provider' => 'users'],
        // Bearer-token guard used by every /api/v1 route behind auth:sanctum.
        // Sanctum registers the 'sanctum' driver in its service provider, but
        // the guard itself must be declared here for Auth::guard('sanctum')
        // (and therefore the auth:sanctum middleware) to resolve.
        'sanctum' => ['driver' => 'sanctum', 'provider' => 'users'],
    ],
    'providers' => ['users' => ['driver' => 'eloquent', 'model' => User::class]],
    'passwords' => ['users' => ['provider' => 'users', 'table' => env('AUTH_PASSWORD_RESET_TOKEN_TABLE', 'password_reset_tokens'), 'expire' => 60, 'throttle' => 60]],
    'password_timeout' => env('AUTH_PASSWORD_TIMEOUT', 10800),
];
