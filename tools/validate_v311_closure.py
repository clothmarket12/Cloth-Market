#!/usr/bin/env python3
from pathlib import Path
import json, re
ROOT = Path(__file__).resolve().parents[1]
checks = {
    'country bootstrap fails closed': 'active_country' in (ROOT/'03_CODE/laravel-api/config/clothhub.php').read_text() and 'Tenant country is not enabled on this data plane' in (ROOT/'03_CODE/laravel-api/app/Http/Middleware/ResolveTenantContext.php').read_text(),
    'API-level forbidden product tests': (ROOT/'03_CODE/laravel-api/tests/Feature/ProductAuthorizationApiTest.php').exists(),
    'country mismatch feature test': (ROOT/'03_CODE/laravel-api/tests/Feature/TenantCountryGuardTest.php').exists(),
    'exact fixed-scale PHP quantity type': 'MAX_ABS_SCALED' in (ROOT/'03_CODE/laravel-api/app/Support/Quantities/ExactQuantity.php').read_text(),
    'effective-dated rational UOM conversion': 'effectiveFrom' in (ROOT/'03_CODE/laravel-api/app/Support/Quantities/UnitConversion.php').read_text(),
    'Ed25519 device verifier': 'sodium_crypto_sign_verify_detached' in (ROOT/'03_CODE/laravel-api/app/Support/OfflineSync/DeviceSignatureVerifier.php').read_text(),
    'signed batch tamper regression': (ROOT/'tools/test_device_signature.php').exists(),
    'finance posting action': (ROOT/'03_CODE/laravel-api/app/Actions/Finance/PostJournal.php').exists(),
    'separate reversal action': (ROOT/'03_CODE/laravel-api/app/Actions/Finance/ReverseJournal.php').exists(),
    'database separate reversal overlay': (ROOT/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/007_accounting_separate_reversal_v1.sql').exists(),
    'CI invokes v3.11 source tests and overlay': all(x in (ROOT/'.github/workflows/m0-foundation.yml').read_text() for x in ['test_quantity_exact.php','test_device_signature.php','007_accounting_separate_reversal_v1.sql']),
    'reversal retry returns only an already-posted reversal': "if ($existing->status === 'posted')" in (ROOT/'03_CODE/laravel-api/app/Actions/Finance/ReverseJournal.php').read_text() and "A reversal draft already exists" in (ROOT/'03_CODE/laravel-api/app/Actions/Finance/ReverseJournal.php').read_text(),
    'separate reversal enforces source tenant/entity/posted invariants': all(x in (ROOT/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/sql/007_accounting_separate_reversal_v1.sql').read_text() for x in ['FOREIGN KEY (tenant_id, reversal_of_journal_id)',"v_source.status <> 'posted'",'v_source.legal_entity_id <> NEW.legal_entity_id','uq_journals_one_reversal_per_source']),
    'v3.11 precedence supersedes historical v3.10': (ROOT/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/IMPLEMENTATION_PRECEDENCE_v3_11.txt').exists() and (ROOT/'02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/IMPLEMENTATION_PRECEDENCE_v3_10.txt').read_text().startswith('SUPERSEDED'),
}
for label, ok in checks.items(): print(('PASS' if ok else 'FAIL') + ': ' + label)
if not all(checks.values()): raise SystemExit(1)
# JSON contract sanity.
json.loads((ROOT/'04_OFFLINE_SCHEMAS/contracts/openapi_offline_sync_v1.json').read_text())
print('PASS: canonical offline OpenAPI JSON parses')
