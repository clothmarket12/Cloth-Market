#!/usr/bin/env python3
"""Static validation for M0 JSON contract and offline schema parity."""
from pathlib import Path
import json, re
R=Path(__file__).resolve().parents[1]
spec=json.loads((R/'04_OFFLINE_SCHEMAS/contracts/openapi_offline_sync_v1.json').read_text())
assert spec['openapi']=='3.1.0'
for p in ['/sync/batches','/sync/batches/{batch_id}','/sync/changes','/sync/acknowledgements']:
    assert p in spec['paths'], f'missing OpenAPI path {p}'
statuses=spec['components']['schemas']['CommandResult']['properties']['status']['enum']
assert statuses==['accepted','duplicate','rejected','conflict','review_required']
required=['local_device_context','local_products','local_variants','local_stock_locations','local_stock_quota_leases','local_stock_quota_lease_lines','offline_sales','offline_sale_lines','offline_sale_tenders','sync_outbox','sync_batches','sync_conflicts','sync_state','receipt_print_jobs']
files=[R/'04_OFFLINE_SCHEMAS/mobile_sqlite/001_mobile_pos_offline_v1.sql',R/'04_OFFLINE_SCHEMAS/desktop_postgres/001_desktop_pos_offline_v1.sql']
def parse_tables(path):
    sql=path.read_text(); tables={}
    for match in re.finditer(r'CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(', sql, re.I):
        name=match.group(1); pos=match.end(); depth=1; end=pos
        while depth and end < len(sql):
            if sql[end]=='(': depth+=1
            elif sql[end]==')': depth-=1
            end+=1
        body=sql[pos:end-1]; parts=[]; start=0; nesting=0
        for i,ch in enumerate(body):
            if ch=='(': nesting+=1
            elif ch==')': nesting-=1
            elif ch==',' and nesting==0:
                parts.append(body[start:i].strip()); start=i+1
        parts.append(body[start:].strip())
        columns=[]
        for part in parts:
            head=part.split(None,1)[0].strip('\"') if part else ''
            if not re.match(r'^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT|EXCLUDE)(\b|\()', head, re.I):
                columns.append(head)
        tables[name]=set(columns)
    return tables
mobile=parse_tables(files[0]); desktop=parse_tables(files[1])
assert set(mobile)==set(desktop), f'table inventory differs: mobile-only={set(mobile)-set(desktop)} desktop-only={set(desktop)-set(mobile)}'
for table in sorted(mobile):
    assert mobile[table]==desktop[table], f'{table} column mismatch: mobile-only={mobile[table]-desktop[table]} desktop-only={desktop[table]-mobile[table]}'
for f in files:
    for table in required:
        assert table in parse_tables(f), f'{f.name} missing table {table}'
for col in ['sequence_no','payload_version','quota_lease_id','quantity_scaled','price_snapshot_json','tax_snapshot_json','tender_type','receipt_payload_json']:
    for f in files:
        assert col in f.read_text(), f'{f.name} missing {col}'

# Ensure every tenant-owned table in the full reference schema is covered by RLS.
reference_sql = (R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/clothhub_supabase_reference_schema_v3_5.sql').read_text()
rls_sql = (R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/005_full_schema_transaction_local_rls_v1.sql').read_text()
tenant_tables = set()
for match in re.finditer(r'CREATE TABLE(?: IF NOT EXISTS)?\s+([\w.]+)\s*\((.*?)\n\);', reference_sql, re.S|re.I):
    if re.search(r'\btenant_id\b', match.group(2), re.I):
        tenant_tables.add(match.group(1).split('.')[-1])
covered = set(re.findall(r"'([a-z_]+)'", re.search(r'FOREACH t IN ARRAY ARRAY\[(.*?)\] LOOP', rls_sql, re.S).group(1)))
covered.update({'tenants', 'tenant_memberships'})
missing = tenant_tables - covered
assert not missing, f'full reference RLS inventory missing tables: {sorted(missing)}'
assert 'Integration' in (R/'03_CODE/laravel-api/phpunit.xml').read_text(), 'PHPUnit is not configured to run RLS integration tests'
assert 'outbox_messages' in (R/'03_CODE/laravel-api/database/reference/rls_app_role_policies.sql').read_text(), 'starter outbox table is not covered by RLS'
assert 'sessions, cache, cache_locks, jobs, job_batches, failed_jobs' in (R/'03_CODE/laravel-api/database/reference/grant_runtime_role.sql').read_text(), 'starter runtime role misses framework tables'
assert 'GRANT USAGE, SELECT ON SEQUENCE' in (R/'03_CODE/laravel-api/database/reference/grant_runtime_role.sql').read_text(), 'starter runtime role misses sequence grants'
assert 'TenantApiLeastPrivilegeTest' in (R/'03_CODE/laravel-api/tests/Feature/TenantApiLeastPrivilegeTest.php').read_text(), 'end-to-end least-privilege API test is missing'
assert 'SET LOCAL ROLE clothhub_test_app' in (R/'03_CODE/laravel-api/tests/Feature/TenantApiLeastPrivilegeTest.php').read_text(), 'least-privilege API test does not switch to RLS role'
print(f'PASS: OpenAPI contract, offline schema parity, {len(tenant_tables)} full-reference tenant tables covered by RLS, integration suite configured')

# Runtime and migration roles are distinct; verify the starter SQL grant contract exists.
api = R/'03_CODE/laravel-api'
grant_sql = (api/'database/reference/grant_runtime_role.sql').read_text()
assert 'clothhub_app' in grant_sql and 'NOBYPASSRLS' in grant_sql
for token in ['sessions', 'cache_locks', 'jobs', 'personal_access_tokens_id_seq', 'failed_jobs_id_seq']:
    assert token in grant_sql, f'runtime role grant missing {token}'
assert 'pgsql_migrations' in (api/'config/database.php').read_text(), 'separate migration connection is missing'
assert 'migrate --database=pgsql_migrations' in (api/'README.md').read_text(), 'README must direct schema migrations through DDL connection'
workflow = (R/'.github/workflows/m0-foundation.yml').read_text()
for marker in ['grant_runtime_role.sql', 'verify_runtime_role_grants.sql', 'migrate:fresh --database=pgsql_migrations']:
    assert marker in workflow, f'CI is missing runtime/migration role gate: {marker}'
