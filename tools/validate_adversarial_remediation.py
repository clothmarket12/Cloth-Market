#!/usr/bin/env python3
"""Static regression checks for adversarial review findings; not PostgreSQL execution proof."""
from pathlib import Path
import json, re
R=Path(__file__).resolve().parents[1]
API=R/'03_CODE/laravel-api'
checks=[]
def has(path, markers):
    text=path.read_text(encoding='utf-8')
    for m in markers: assert m in text, f'{path.relative_to(R)} missing {m!r}'

has(API/'database/reference/rls_app_role_policies.sql', ['outbox_messages','membership_branch_access','current_setting(%L, true)'])
has(API/'database/migrations/2026_12_03_000007_create_personal_access_tokens_table.php', ["uuidMorphs('tokenable')"])
has(API/'app/Jobs/Middleware/WithTenantDatabaseContext.php', ["set_config('app.user_id'", "set_config('app.tenant_id'", 'TenantMembership::query()', '$tenantContext->clear()'])
has(API/'tests/Integration/TenantJobContextTest.php', ['SET LOCAL ROLE clothhub_test_app','WithTenantDatabaseContext','current_setting','test_job_middleware_clears_transaction_local_context_after_job_exception'])
has(API/'config/clothhub_permissions.php', ['catalogue.products.read','pos.sales.create','supplier','customer',"'access' => 'read'","'access' => 'write'"])
has(API/'app/Support/Authorization/MembershipAuthorization.php', ["'read_only'","'operational'","'manager'",'default => false'])
has(API/'database/migrations/2026_12_03_000008_create_membership_branch_access.php', ['chk_membership_branch_access_level','read_only','operational','manager',"default('read_only')"])
has(API/'tests/Feature/MembershipAuthorizationTest.php', ['Read-only assignment must block branch writes.','access_level'])
has(API/'app/Support/Authorization/MembershipAuthorization.php', ['membership_branch_access','return false'])
has(API/'app/Policies/ProductPolicy.php', ["viewAny(User $user)", "catalogue.products.read", "catalogue.products.create"])
has(API/'database/tests/semantic_constraints_negative.sql', ['quota line location/lease branch tuple','sale/register branch tuple','journal/period legal-entity tuple','review product/variant tuple','functional currency matches legal entity','functional amount matches FX rate snapshot'])
has(R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/004_semantic_composite_constraints_v1.sql', ['fk_stock_movements_branch_same_entity','fk_journal_period_same_entity','fk_journal_line_account_same_entity','uq_legal_entities_tenant_id_functional_currency','fk_journal_line_functional_currency_same_entity'])
has(R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/clothhub_supabase_reference_schema_v3_5.sql', ['functional_currency_code char(3) NOT NULL','functional_debit numeric(20,4) NOT NULL','functional_credit numeric(20,4) NOT NULL','exchange_rate_to_functional numeric(24,12) NOT NULL','round(debit * exchange_rate_to_functional, 4)'])
acct_sql=(R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/006_accounting_posting_guards_v1.sql')
has(acct_sql, ['clothhub_post_journal','sum(functional_debit)','sum(functional_credit)','FOR UPDATE','clothhub_finance_executor','GRANT USAGE ON SCHEMA public TO clothhub_app, clothhub_test_app','GRANT USAGE, CREATE ON SCHEMA public','REVOKE CREATE ON SCHEMA public','GRANT UPDATE (status) ON fiscal_periods','REVOKE DELETE, TRUNCATE ON journals','SECURITY DEFINER','A journal line cannot be moved','Posted/reversed journal headers are immutable','BEFORE INSERT OR UPDATE OR DELETE ON journals'])
has(API/'database/tests/accounting_posting_guards_negative.sql', ['functionally unbalanced transaction amounts','mixed transaction currencies post when functional-currency totals balance','PASS: closed fiscal period rejected','PASS: posted journal lines immutable','PASS: in-place reversal rejected','PASS: posted journal deletion rejected'])
has(R/'06_ADVERSARIAL_REVIEW/PERFORMANCE_ACCEPTANCE_PROFILE_v1.md', ['10,000 concurrent shoppers','5,000 concurrent staff/POS users','p95','100 business transaction writes/second'])
has(API/'tests/load/k6_foundation.js', ['ramping-vus','constant-arrival-rate','p(95)<250','p(99)<1500'])
has(R/'06_ADVERSARIAL_REVIEW/COUNTRY_CONTROL_PLANE_IDENTITY_TOPOLOGY_v1.md', ['global_identity_id','tenant registry','country data plane'])
# Queue context is established before membership lookup (future RLS-safe ordering).
job=(API/'app/Jobs/Middleware/WithTenantDatabaseContext.php').read_text()
assert job.index("set_config('app.tenant_id'") < job.index('TenantMembership::query()')
assert job.index("set_config('app.user_id'") < job.index('TenantMembership::query()')
# Canonical contract JSON schemas and route parity.
spec=json.loads((R/'04_OFFLINE_SCHEMAS/contracts/openapi_offline_sync_v1.json').read_text())
assert 'QuantityDecimalString' in spec['components']['schemas']
assert 'CashSalePayload' in spec['components']['schemas']
assert '/sync/acknowledgements' in spec['paths']
# The v3.5 Word source must no longer carry the obsolete device_signature envelope/ack route.
import zipfile, xml.etree.ElementTree as ET
docx=R/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/23_Offline_POS_Local_Schemas_and_Sync_Protocol_v3_5.docx'
with zipfile.ZipFile(docx) as z: xml=z.read('word/document.xml')
xml_text=' '.join(t.text or '' for t in ET.fromstring(xml).iter() if t.tag.endswith('}t'))
assert '\"signature\"' in xml_text or 'signature' in xml_text
assert 'device_signature' not in xml_text
assert '/api/v1/sync/batches/{batch_id}' in xml_text
assert '/api/v1/sync/acknowledgements' in xml_text
assert 'not defined by Sync OpenAPI v1' in xml_text
# The obsolete control DB env var must not return.
assert 'CONTROL_DB_CONNECTION' not in (API/'.env.example').read_text()
assert not (API/'config/database.php').read_text().count('pgsql_control')
# Paired local schemas have identical logical table/column inventories.
def tables(p):
    sql=p.read_text(); d={}
    for m in re.finditer(r'CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(',sql,re.I):
        name=m.group(1); i=m.end(); depth=1; j=i
        while depth and j<len(sql):
            depth += (sql[j]=='(') - (sql[j]==')'); j+=1
        body=sql[i:j-1]; parts=[]; st=0; lev=0
        for k,ch in enumerate(body):
            if ch=='(': lev+=1
            elif ch==')': lev-=1
            elif ch==',' and lev==0: parts.append(body[st:k].strip()); st=k+1
        parts.append(body[st:].strip()); cols=set()
        for part in parts:
            h=part.split(None,1)[0] if part else ''
            if not re.match(r'^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT|EXCLUDE)(\b|\()',h,re.I): cols.add(h.strip('"'))
        d[name]=cols
    return d
m=tables(R/'04_OFFLINE_SCHEMAS/mobile_sqlite/001_mobile_pos_offline_v1.sql')
d=tables(R/'04_OFFLINE_SCHEMAS/desktop_postgres/001_desktop_pos_offline_v1.sql')
assert m==d, 'mobile/desktop local schema parity mismatch'
print(f'PASS: adversarial remediation static checks; local schemas match across {len(m)} tables')
print('NOTE: This is static validation. Execute PostgreSQL 16 overlays, PHPunit, CI, k6 and cryptographic protocol tests in the target environment.')
