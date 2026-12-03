# Official Technical References

These are living docs. The AI agent must check current content before implementation.

- Laravel 13 release/support policy: https://laravel.com/docs/13.x/releases
- Laravel agent instructions: https://laravel.com/for/agents
- Laravel Sanctum: https://laravel.com/docs/13.x/sanctum
- Laravel deployment/server requirements: https://laravel.com/docs/13.x/deployment
- Supabase PostgreSQL connection modes: https://supabase.com/docs/guides/database/connecting-to-postgres
- Supabase Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase Storage: https://supabase.com/docs/guides/storage
- Tauri v2 security/capabilities: https://v2.tauri.app/security/
- Flutter offline-first architecture: https://docs.flutter.dev/app-architecture/design-patterns/offline-first
- SQLite documentation: https://www.sqlite.org/docs.html
- PostgreSQL documentation: https://www.postgresql.org/docs/

## Version baseline

As checked on 2026-12-03, Laravel 13.x is the current major documented line and supports PHP 8.3-8.5. This package targets PHP 8.4 but requires the agent to re-check the live Laravel and package compatibility before locking dependencies.

## Supabase connection notes

Supabase documents direct, session-pooler and transaction-pooler connections. For a persistent Laravel/PDO application, prefer direct connectivity where the runtime supports it; otherwise evaluate session pooling. Transaction pooling has session-state and prepared-statement limitations; do not select it without compatibility tests. Supabase secret keys can bypass RLS and must never be exposed in client apps.


## Current requirements authority (v3.16)
Use Master SRS v3.5 and the 161-row `REQUIREMENT_TRACEABILITY_v3_16.csv`; DEC-001..024 are approved decisions and OPEN-GATE-001..017 are unresolved gates. See `VERSION_PRECEDENCE_v3_16.txt`.
