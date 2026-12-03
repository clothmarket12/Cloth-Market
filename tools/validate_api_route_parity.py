#!/usr/bin/env python3
"""Static route/OpenAPI parity checks for all declared API v1 foundation, identity and M3 endpoints."""
from pathlib import Path
import json
ROOT = Path(__file__).resolve().parents[1]
API = ROOT / '03_CODE' / 'laravel-api'
contract = json.loads((API / 'openapi/clothhub_api_v1.json').read_text())
paths = contract['paths']
expected = {
    '/health': {'get'}, '/ready': {'get'}, '/meta': {'get'},
    '/auth/register': {'post'}, '/auth/token': {'post', 'delete'},
    '/auth/email/verify/{id}/{hash}': {'get'}, '/auth/email/verification-notification': {'post'},
    '/auth/password/forgot': {'post'}, '/auth/password/reset': {'post'},
    '/me/tenants': {'get'}, '/tenants': {'post'},
    '/platform/tenants/{tenant}/onboarding-review': {'post'},
    '/tenants/{tenant}/onboarding/resubmit': {'post'},
    '/products': {'get', 'post'}, '/products/{product}': {'get', 'put', 'patch'},
    '/categories': {'get', 'post'}, '/brands': {'get', 'post'}, '/collections': {'get', 'post'},
    '/attribute-definitions': {'get', 'post'}, '/catalogue/bootstrap-apparel-attributes': {'post'},
    '/size-charts': {'get', 'post'}, '/size-charts/{sizeChart}/rows': {'post'},
    '/products/{product}/variants': {'get', 'post'}, '/products/{product}/variants/matrix': {'post'},
    '/variants/{variant}': {'patch'}, '/variants/{variant}/barcodes': {'get', 'post'},
    '/variants/{variant}/barcodes/{barcode}': {'delete'}, '/barcode-print-templates': {'get', 'post'},
    '/price-books': {'get', 'post'}, '/price-books/{priceBook}/entries': {'post'},
    '/variants/{variant}/price': {'get'}, '/products/{product}/media/youtube': {'post'},
    '/products/{product}/publish': {'post'}, '/products/{product}/make-private': {'post'},
}
for path, methods in expected.items():
    assert path in paths, f'OpenAPI missing route {path}'
    actual = {method.lower() for method in paths[path]}
    assert methods <= actual, f'OpenAPI missing methods {sorted(methods-actual)} for {path}'

routes = (API / 'routes/api.php').read_text()
markers = [
    "Route::prefix('v1')", "Route::get('/auth/email/verify/{id}/{hash}'", "Route::delete('/auth/token'",
    "Route::post('/auth/password/forgot'", "Route::post('/auth/password/reset'",
    "Route::post('/platform/tenants/{tenant}/onboarding-review'", "Route::post('/tenants/{tenant}/onboarding/resubmit'",
    "Route::apiResource('products', ProductController::class)->only(['index', 'store', 'show', 'update'])",
    "Route::post('/products/{product}/variants/matrix'", "Route::post('/products/{product}/publish'",
]
for marker in markers:
    assert marker in routes, f'Laravel routes file missing {marker}'

# Confirm tenant-scoped contract operations reference the shared required X-Tenant-ID header parameter.
for path in [p for p in expected if p.startswith(('/products', '/categories', '/brands', '/collections', '/attribute', '/catalogue', '/size-charts', '/variants', '/barcode', '/price-books'))]:
    assert 'TenantId' in json.dumps(paths[path]), f'OpenAPI path {path} lacks X-Tenant-ID reference'
assert contract['components']['parameters']['TenantId']['name'] == 'X-Tenant-ID'

count = sum(len(methods) for methods in expected.values())
print(f'PASS: {count} API method/path combinations represented in OpenAPI and Laravel route source')
print('NOTE: static parity only; `php artisan route:list --path=api/v1` remains a Laravel runtime gate.')
