#!/usr/bin/env python3
"""Static M3 catalogue source/contract checks; not a substitute for PostgreSQL/Laravel runtime tests."""
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / '03_CODE' / 'laravel-api'
MIGRATION = API / 'database/migrations/2026_12_03_000011_expand_product_catalogue.php'
ROUTES = (API / 'routes/api.php').read_text()
MIGRATION_TEXT = MIGRATION.read_text()
OPENAPI = json.loads((API / 'openapi/clothhub_api_v1.json').read_text())
RLS = (API / 'database/reference/rls_app_role_policies.sql').read_text()
GRANTS = (API / 'database/reference/grant_runtime_role.sql').read_text()

# M3 table set: catalogue taxonomy, apparel dimensions, localization, size charts, pricing and barcode/channel metadata.
tables = [
    'product_categories', 'product_brands', 'product_collections', 'product_attribute_definitions',
    'product_variant_attribute_values', 'product_localizations', 'product_size_charts', 'product_size_chart_rows',
    'price_books', 'price_book_entries', 'product_barcodes', 'barcode_print_templates', 'product_channel_listings',
]
for table in tables:
    assert re.search(r"Schema::create\('" + re.escape(table) + r"'", MIGRATION_TEXT), f'M3 migration missing table {table}'
    assert f"'{table}'" in RLS, f'M3 RLS inventory missing {table}'
    assert table in GRANTS, f'M3 runtime grants missing {table}'

# Database invariants that must survive API-layer validation bypasses.
for invariant in [
    'uq_product_media_one_primary_image', 'uq_products_default_slug',
    'ck_product_media_video_duration', 'ck_product_media_720p',
    'uq_product_barcodes_active_value', 'uq_product_barcodes_primary_variant',
    'trg_price_entry_no_overlap', 'trg_product_category_no_cycle',
]:
    assert invariant in MIGRATION_TEXT, f'M3 DB invariant absent: {invariant}'

# Every route below must exist in both Laravel route source and OpenAPI.
expected = {
    '/products': {'get', 'post'},
    '/products/{product}': {'get', 'put', 'patch'},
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
    assert path in OPENAPI['paths'], f'OpenAPI missing M3 path {path}'
    actual = {m.lower() for m in OPENAPI['paths'][path]}
    assert methods <= actual, f'OpenAPI missing methods on {path}: {methods-actual}'
    assert ('TenantId' in json.dumps(OPENAPI['paths'][path]) or 'X-Tenant-ID' in json.dumps(OPENAPI['paths'][path])), f'OpenAPI missing tenant selector on {path}'

route_markers = [
    "Route::apiResource('products', ProductController::class)->only(['index', 'store', 'show', 'update'])",
    "Route::get('/categories'", "Route::post('/categories'", "Route::get('/brands'", "Route::post('/brands'",
    "Route::get('/collections'", "Route::post('/collections'", "Route::get('/attribute-definitions'",
    "Route::post('/attribute-definitions'", "Route::post('/catalogue/bootstrap-apparel-attributes'",
    "Route::get('/size-charts'", "Route::post('/size-charts'", "Route::post('/size-charts/{sizeChart}/rows'",
    "Route::get('/products/{product}/variants'", "Route::post('/products/{product}/variants'",
    "Route::post('/products/{product}/variants/matrix'", "Route::patch('/variants/{variant}'",
    "Route::get('/variants/{variant}/barcodes'", "Route::post('/variants/{variant}/barcodes'",
    "Route::delete('/variants/{variant}/barcodes/{barcode}'", "Route::get('/barcode-print-templates'",
    "Route::post('/barcode-print-templates'", "Route::get('/price-books'", "Route::post('/price-books'",
    "Route::post('/price-books/{priceBook}/entries'", "Route::get('/variants/{variant}/price'",
    "Route::post('/products/{product}/media/youtube'", "Route::post('/products/{product}/publish'",
    "Route::post('/products/{product}/make-private'",
]
for marker in route_markers:
    assert marker in ROUTES, f'Laravel routes missing {marker}'

# Sensitive catalogue operations must have permission checks, not merely auth/tenant middleware.
price_controller = (API / 'app/Http/Controllers/Api/V1/Catalogue/PriceBookController.php').read_text()
barcode_controller = (API / 'app/Http/Controllers/Api/V1/Catalogue/ProductBarcodeController.php').read_text()
feature_test = (API / 'tests/Feature/ProductCatalogueApiTest.php').read_text()
assert price_controller.count("authorize('managePrices', Product::class)") >= 2, 'Price book create/entry must require managePrices'
assert "authorize('readBarcodes', Product::class)" in barcode_controller, 'Barcode listing must require readBarcodes'
assert 'test_read_only_catalogue_member_cannot_write_prices_or_read_barcodes_without_specific_permissions' in feature_test, 'Missing M3 RBAC regression test'

# Ensure media remains fail-closed until trusted verification/object storage integrations exist.
media_controller = (API / 'app/Http/Controllers/Api/V1/Catalogue/ProductMediaController.php').read_text()
publish_action = (API / 'app/Actions/Catalogue/PublishProduct.php').read_text()
assert "'processing_status' => 'pending_validation'" in media_controller
assert "where('processing_status', 'ready')" in publish_action
assert '202' in media_controller

# Required route/controller/request/policy assets exist.
required_files = [
    'app/Http/Controllers/Api/V1/Catalogue/CatalogueReferenceController.php',
    'app/Http/Controllers/Api/V1/Catalogue/ProductVariantController.php',
    'app/Http/Controllers/Api/V1/Catalogue/ProductBarcodeController.php',
    'app/Http/Controllers/Api/V1/Catalogue/PriceBookController.php',
    'app/Http/Controllers/Api/V1/Catalogue/ProductMediaController.php',
    'app/Actions/Catalogue/GenerateVariantMatrix.php',
    'app/Actions/Catalogue/ResolveVariantPrice.php',
    'app/Support/Catalogue/VariantMatrixGenerator.php',
    'tests/Feature/ProductCatalogueApiTest.php',
    'tests/Unit/VariantMatrixGeneratorTest.php',
]
for name in required_files:
    assert (API / name).is_file(), f'M3 file missing: {name}'

print(f'PASS: M3 source inventory ({len(tables)} tables), database guardrails, {sum(map(len, expected.values()))} API method/path combinations, route/controller/request/test assets')
print('NOTE: static checks only. PostgreSQL 16 migration/RLS execution, route:list, Laravel boot and PHPUnit remain mandatory runtime gates.')
