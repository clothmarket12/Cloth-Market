<?php

return [
    'default' => env('DB_CONNECTION', 'pgsql'),
    'connections' => [
        'pgsql' => [
            'driver' => 'pgsql', 'url' => env('DB_URL'), 'host' => env('DB_HOST', '127.0.0.1'),
            'port' => env('DB_PORT', '5432'), 'database' => env('DB_DATABASE', 'clothhub_dev'),
            'username' => env('DB_USERNAME', 'clothhub_app'), 'password' => env('DB_PASSWORD', ''),
            'charset' => 'utf8', 'prefix' => '', 'prefix_indexes' => true,
            'search_path' => env('DB_SEARCH_PATH', 'public'), 'sslmode' => env('DB_SSLMODE', 'require'),
            'options' => extension_loaded('pdo_pgsql') ? array_filter([PDO::ATTR_TIMEOUT => 5]) : [],
        ],
        'pgsql_migrations' => [
            'driver' => 'pgsql', 'url' => env('DB_MIGRATION_URL'),
            'host' => env('DB_MIGRATION_HOST', env('DB_HOST', '127.0.0.1')),
            'port' => env('DB_MIGRATION_PORT', env('DB_PORT', '5432')),
            'database' => env('DB_MIGRATION_DATABASE', env('DB_DATABASE', 'clothhub_dev')),
            'username' => env('DB_MIGRATION_USERNAME', 'clothhub_migrator'),
            'password' => env('DB_MIGRATION_PASSWORD', ''),
            'charset' => 'utf8', 'prefix' => '', 'prefix_indexes' => true,
            'search_path' => env('DB_SEARCH_PATH', 'public'),
            'sslmode' => env('DB_MIGRATION_SSLMODE', env('DB_SSLMODE', 'require')),
            'options' => extension_loaded('pdo_pgsql') ? array_filter([PDO::ATTR_TIMEOUT => 5]) : [],
        ],
        'sqlite' => ['driver' => 'sqlite', 'database' => env('DB_DATABASE', database_path('database.sqlite')), 'prefix' => '', 'foreign_key_constraints' => true],
    ],
    'migrations' => ['table' => 'migrations', 'update_date_on_publish' => true],
    'redis' => ['client' => env('REDIS_CLIENT', 'phpredis'), 'options' => ['cluster' => env('REDIS_CLUSTER', 'redis'), 'prefix' => env('REDIS_PREFIX', 'clothhub_database_')], 'default' => ['url' => env('REDIS_URL'), 'host' => env('REDIS_HOST', '127.0.0.1'), 'username' => env('REDIS_USERNAME'), 'password' => env('REDIS_PASSWORD'), 'port' => env('REDIS_PORT', '6379'), 'database' => env('REDIS_DB', '0')]],
];
