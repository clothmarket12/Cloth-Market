#!/usr/bin/env python3
"""Static checks for the ClothHub M1 Laravel foundation; does not replace PHPUnit/runtime proof."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / "03_CODE/laravel-api"

required = {
    "bootstrap/app.php": ["RequestCorrelation::class", "ApiVersionHeaders::class", "shouldRenderJsonWhen", "validation_failed"],
    "routes/api.php": ["/health", "/ready", "/meta", "throttle:api", "auth:sanctum", "tenant.context", "withoutMiddleware(EnsureFrontendRequestsAreStateful::class)"],
    "app/Http/Middleware/RequestCorrelation.php": ["X-Request-ID", "request_id"],
    "app/Http/Middleware/ApiVersionHeaders.php": ["X-ClothHub-API-Version", "no-store"],
    "app/Http/Controllers/Api/V1/HealthController.php": ["select 1", "not_ready", "supported"],
    "app/Providers/AppServiceProvider.php": ["RateLimiter::for('api'", "Gate::policy"],
    "tests/Feature/HealthEndpointTest.php": ["test_liveness_does_not_open_a_database_connection", "unknown_api_route", "validation_errors", "test_api_rate_limit_returns_a_standard_429_envelope", "test_unexpected_api_errors_do_not_leak_exception_messages"],
    "tests/Feature/ReadinessEndpointTest.php": ["test_readiness_checks", "test_readiness_returns"],
    "tests/Feature/ApiMetadataTest.php": ["current_and_supported_api_versions"],
    "tests/Feature/TenantApiLeastPrivilegeTest.php": ["SET LOCAL ROLE clothhub_test_app", "assertCreated", "assertForbidden"],
    "app/Http/Controllers/Api/V1/ProductController.php": ["setStatusCode(201)"],
}
errors = []
for rel, markers in required.items():
    path = API / rel
    if not path.is_file():
        errors.append(f"Missing M1 file: {rel}")
        continue
    content = path.read_text(encoding="utf-8")
    for marker in markers:
        if marker not in content:
            errors.append(f"{rel}: missing marker {marker!r}")

# Liveness/readiness/meta must remain outside the DB-backed cache rate limiter group.
routes_text = (API / "routes/api.php").read_text(encoding="utf-8")
probe_pos = [routes_text.find("Route::get('/" + path + "'") for path in ("health", "ready", "meta")]
limit_pos = routes_text.find("Route::middleware('throttle:api')")
if any(pos < 0 for pos in probe_pos) or limit_pos < 0 or not all(pos < limit_pos for pos in probe_pos):
    errors.append("Operational probe routes must be registered before/outside the throttle:api group")

spec_path = API / "openapi/clothhub_api_v1.json"
try:
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    if spec.get("openapi") != "3.1.0":
        errors.append("OpenAPI foundation spec must declare 3.1.0")
    for path in ("/health", "/ready", "/meta", "/products", "/products/{product}"):
        if path not in spec.get("paths", {}):
            errors.append(f"OpenAPI foundation spec missing path {path}")
except Exception as exc:
    errors.append(f"OpenAPI foundation spec invalid: {exc}")

for rel in ("bootstrap/cache/.gitkeep", "storage/framework/cache/data/.gitkeep", "storage/framework/sessions/.gitkeep", "storage/framework/views/.gitkeep", "storage/logs/.gitkeep"):
    if not (API / rel).is_file():
        errors.append(f"Missing Laravel writable path marker: {rel}")

if errors:
    print("FAIL: M1 static foundation checks")
    print("\n".join(f"- {e}" for e in errors))
    raise SystemExit(1)

print("PASS: M1 foundation files, routes, middleware, tests and OpenAPI v1 contract are present")
print("NOTE: Static validation only; execute php artisan route:list and PHPUnit in the Composer/PostgreSQL CI environment")
