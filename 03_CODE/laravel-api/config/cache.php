<?php

return ['default' => env('CACHE_STORE', 'database'), 'stores' => [
    'array' => ['driver' => 'array', 'serialize' => false],
    'database' => ['driver' => 'database', 'connection' => env('DB_CACHE_CONNECTION'), 'table' => env('DB_CACHE_TABLE', 'cache'), 'lock_connection' => env('DB_CACHE_LOCK_CONNECTION'), 'lock_table' => env('DB_CACHE_LOCK_TABLE')],
    'redis' => ['driver' => 'redis', 'connection' => env('REDIS_CACHE_CONNECTION', 'cache'), 'lock_connection' => env('REDIS_CACHE_LOCK_CONNECTION', 'default')],
], 'prefix' => env('CACHE_PREFIX', 'clothhub_cache_')];
