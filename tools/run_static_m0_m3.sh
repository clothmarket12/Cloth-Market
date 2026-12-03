#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
API="03_CODE/laravel-api"
# Portable interpreter: CI/Linux uses python3; Windows dev machines may only have `python`.
PY="${PYTHON_BIN:-python3}"
"$PY" tools/validate_env_bootstrap.py
"$PY" tools/validate_m0_artifacts.py
"$PY" tools/validate_m1_foundation.py
"$PY" tools/validate_m2_foundation.py
"$PY" tools/validate_m3_catalogue.py
"$PY" tools/validate_api_route_parity.py
"$PY" tools/validate_sql_lexical.py
"$PY" tools/validate_v311_closure.py
"$PY" tools/validate_adversarial_remediation.py
"$PY" tools/validate_quantity_contract.py
"$PY" tools/test_offline_sqlite.py
php tools/test_quantity_exact.php
php tools/test_device_signature.php
php tools/test_variant_matrix.php
# Exclude vendor/ — the dependency tree is not pack source.
find "$API" -name '*.php' -not -path '*/vendor/*' -print0 | xargs -0 -n1 php -l
printf '\nPASS: all locally executable static/offline checks completed.\n'
printf 'NOTE: this script does not run Composer, Laravel, PHPUnit, PostgreSQL, RLS, k6 or hosted CI.\n'

"$PY" tools/validate_ci_runtime_role.py
"$PY" tools/validate_v3_18_project_control.py
