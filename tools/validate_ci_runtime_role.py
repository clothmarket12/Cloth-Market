#!/usr/bin/env python3
from pathlib import Path
import re, sys
ROOT = Path(__file__).resolve().parents[1]
w = (ROOT / '.github/workflows/m0-foundation.yml').read_text()
role_sql = (ROOT / '03_CODE/laravel-api/database/tests/ci_enable_runtime_login.sql').read_text()
verify_sql = (ROOT / '03_CODE/laravel-api/database/tests/verify_ci_runtime_login.sql').read_text()
test = (ROOT / '03_CODE/laravel-api/tests/Feature/RuntimeDatabaseRoleTest.php').read_text()
phpunit = re.search(r'- name: Run PHPUnit \(PostgreSQL\)(.*?)(?=\n      - name:|\Z)', w, re.S)
assert phpunit, 'PHPUnit workflow step missing'
block = phpunit.group(1)
assert 'DB_USERNAME: clothhub_app' in block, 'PHPUnit must use clothhub_app, not postgres'
assert 'DB_PASSWORD: clothhub_ci_test_only' in block, 'CI-only runtime password missing'
assert 'CLOUTHUB_EXPECTED_DB_ROLE' not in block and 'CLOTHHUB_EXPECTED_DB_ROLE: clothhub_app' in block
assert 'ci_enable_runtime_login.sql' in w and 'verify_ci_runtime_login.sql' in w
assert "ALTER ROLE clothhub_app LOGIN PASSWORD 'clothhub_ci_test_only'" in role_sql
assert 'GRANT clothhub_test_app TO clothhub_app' in role_sql
for token in ['rolsuper', 'rolbypassrls', 'rolcreatedb', 'rolcreaterole', 'rolinherit', 'has_schema_privilege', 'migrations', 'products']:
    assert token in verify_sql, f'CI role SQL verifier missing {token}'
for token in ['session_name', 'current_name', 'rolsuper', 'rolbypassrls', 'rolinherit', 'can_create_schema', 'can_write_migrations']:
    assert token in test, f'Runtime role PHPUnit test missing {token}'
# Ensure PHPUnit block does not use postgres as app login.
assert not re.search(r'DB_USERNAME:\s*postgres', block)
assert 'migrate:rollback' not in block and 'migrate --database' not in block, 'Migration/admin commands must not be embedded in PHPUnit step'
route_step = re.search(r'- name: Verify API boot and route registration as runtime role(.*?)(?=\n      - name:|\Z)', w, re.S)
assert route_step and 'DB_USERNAME: clothhub_app' in route_step.group(1) and 'php artisan route:list --path=api/v1' in route_step.group(1)
migration_step = re.search(r'- name: Verify migration rollback and reapply using migration-only connection(.*?)(?=\n      - name:|\Z)', w, re.S)
assert migration_step, 'Dedicated migration verification step missing'
assert 'DB_MIGRATION_USERNAME: postgres' in migration_step.group(1) and 'DB_MIGRATION_PASSWORD: postgres' in migration_step.group(1)
assert 'DB_USERNAME: clothhub_app' in migration_step.group(1)
assert 'migrate:rollback --database=pgsql_migrations' in migration_step.group(1)
print('PASS: PHPUnit and route boot use restricted clothhub_app; admin migration commands are isolated to the migration-only connection')
