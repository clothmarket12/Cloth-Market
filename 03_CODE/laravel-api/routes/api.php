<?php

use App\Http\Controllers\Api\V1\HealthController;
use App\Http\Controllers\Api\V1\ProductController;
use App\Http\Controllers\Api\V1\Catalogue\CatalogueReferenceController;
use App\Http\Controllers\Api\V1\Catalogue\ProductVariantController;
use App\Http\Controllers\Api\V1\Catalogue\ProductBarcodeController;
use App\Http\Controllers\Api\V1\Catalogue\PriceBookController;
use App\Http\Controllers\Api\V1\Catalogue\ProductMediaController;
use App\Http\Controllers\Api\V1\Catalogue\ProductPublicationController;
use App\Http\Controllers\Api\V1\Catalogue\ProductSizeChartController;
use App\Http\Controllers\Api\V1\Catalogue\BarcodePrintTemplateController;
use App\Http\Controllers\Api\V1\Auth\AuthenticationController;
use App\Http\Controllers\Api\V1\Auth\VerifyEmailController;
use App\Http\Controllers\Api\V1\Tenants\TenantController;
use App\Http\Controllers\Api\V1\Tenants\TenantOnboardingResubmissionController;
use App\Http\Controllers\Api\V1\Platform\TenantReviewController;
use Laravel\Sanctum\Http\Middleware\EnsureFrontendRequestsAreStateful;
use Illuminate\Support\Facades\Route;

Route::prefix('v1')->group(function (): void {
    // Operational probes are deliberately outside throttle:api. The current rate limiter
    // uses the configured cache store, which is database-backed in the starter profile.
    // Liveness must not acquire a database/cache dependency just to report process health.
    Route::get('/health', [HealthController::class, 'live'])
        ->withoutMiddleware(EnsureFrontendRequestsAreStateful::class)
        ->name('api.v1.health');
    Route::get('/ready', [HealthController::class, 'ready'])->name('api.v1.ready');
    Route::get('/meta', [HealthController::class, 'meta'])->name('api.v1.meta');

    // Public identity endpoints use a dedicated, stricter limiter. No token is issued before email verification.
    Route::middleware('throttle:auth')->group(function (): void {
        Route::post('/auth/register', [AuthenticationController::class, 'register'])->name('api.v1.auth.register');
        Route::post('/auth/token', [AuthenticationController::class, 'issueToken'])->name('api.v1.auth.token');
        Route::post('/auth/refresh', [AuthenticationController::class, 'refresh'])->name('api.v1.auth.refresh');
        Route::post('/auth/password/forgot', [AuthenticationController::class, 'sendPasswordResetLink'])->name('api.v1.auth.password.forgot');
        Route::post('/auth/password/reset', [AuthenticationController::class, 'resetPassword'])->name('api.v1.auth.password.reset');
    });
    Route::get('/auth/email/verify/{id}/{hash}', VerifyEmailController::class)
        ->middleware(['signed', 'throttle:auth-verification'])
        ->withoutMiddleware(EnsureFrontendRequestsAreStateful::class)
        ->name('api.v1.auth.verify-email');

    Route::middleware(['auth:sanctum', 'throttle:api'])->group(function (): void {
        Route::delete('/auth/token', [AuthenticationController::class, 'revokeCurrentToken'])->name('api.v1.auth.token.revoke');
        Route::post('/auth/logout', [AuthenticationController::class, 'logout'])->name('api.v1.auth.logout');
        Route::post('/auth/email/verification-notification', [AuthenticationController::class, 'resendVerification'])
            ->middleware('throttle:auth')->name('api.v1.auth.verification.resend');
        Route::get('/me/tenants', [TenantController::class, 'index'])->middleware('identity.verified')->name('api.v1.me.tenants');
        Route::post('/tenants', [TenantController::class, 'store'])->middleware('identity.verified')->name('api.v1.tenants.store');
        Route::post('/tenants/{tenant}/onboarding/resubmit', TenantOnboardingResubmissionController::class)->middleware('identity.verified')->name('api.v1.tenants.onboarding.resubmit');
        // Platform role is checked in the transactional action; it is distinct from tenant RBAC.
        Route::post('/platform/tenants/{tenant}/onboarding-review', TenantReviewController::class)
            ->middleware('identity.verified')->name('api.v1.platform.tenants.onboarding-review');
    });

    // Throttle:api runs AFTER auth:sanctum + tenant.context so the limiter can
    // resolve the authenticated user and apply the authenticated 240/min tier
    // (SYS5-LAR-002). Anonymous callers still get the default 120/min tier,
    // but only after a 401 is already decided.
    Route::middleware(['auth:sanctum', 'tenant.context'])->group(function (): void {
        Route::middleware('throttle:api')->group(function (): void {
            Route::apiResource('products', ProductController::class)->only(['index', 'store', 'show', 'update']);

            // Tenant taxonomy and apparel attribute dictionary.
            Route::get('/categories', [CatalogueReferenceController::class, 'categories'])->name('api.v1.categories.index');
            Route::post('/categories', [CatalogueReferenceController::class, 'storeCategory'])->name('api.v1.categories.store');
            Route::get('/brands', [CatalogueReferenceController::class, 'brands'])->name('api.v1.brands.index');
            Route::post('/brands', [CatalogueReferenceController::class, 'storeBrand'])->name('api.v1.brands.store');
            Route::get('/collections', [CatalogueReferenceController::class, 'collections'])->name('api.v1.collections.index');
            Route::post('/collections', [CatalogueReferenceController::class, 'storeCollection'])->name('api.v1.collections.store');
            Route::get('/attribute-definitions', [CatalogueReferenceController::class, 'attributes'])->name('api.v1.attribute-definitions.index');
            Route::post('/attribute-definitions', [CatalogueReferenceController::class, 'storeAttribute'])->name('api.v1.attribute-definitions.store');
            Route::post('/catalogue/bootstrap-apparel-attributes', [CatalogueReferenceController::class, 'bootstrapApparelAttributes'])->name('api.v1.catalogue.bootstrap-apparel-attributes');

            // Size charts and measurement rows.
            Route::get('/size-charts', [ProductSizeChartController::class, 'index'])->name('api.v1.size-charts.index');
            Route::post('/size-charts', [ProductSizeChartController::class, 'store'])->name('api.v1.size-charts.store');
            Route::post('/size-charts/{sizeChart}/rows', [ProductSizeChartController::class, 'storeRow'])->name('api.v1.size-charts.rows.store');

            // Product variants and deterministic matrix generation.
            Route::get('/products/{product}/variants', [ProductVariantController::class, 'index'])->name('api.v1.products.variants.index');
            Route::post('/products/{product}/variants', [ProductVariantController::class, 'store'])->name('api.v1.products.variants.store');
            Route::post('/products/{product}/variants/matrix', [ProductVariantController::class, 'matrix'])->name('api.v1.products.variants.matrix');
            Route::patch('/variants/{variant}', [ProductVariantController::class, 'update'])->name('api.v1.variants.update');

            // Barcode registry and controlled print-template definitions.
            Route::get('/variants/{variant}/barcodes', [ProductBarcodeController::class, 'index'])->name('api.v1.variants.barcodes.index');
            Route::post('/variants/{variant}/barcodes', [ProductBarcodeController::class, 'store'])->name('api.v1.variants.barcodes.store');
            Route::delete('/variants/{variant}/barcodes/{barcode}', [ProductBarcodeController::class, 'retire'])->name('api.v1.variants.barcodes.retire');
            Route::get('/barcode-print-templates', [BarcodePrintTemplateController::class, 'index'])->name('api.v1.barcode-print-templates.index');
            Route::post('/barcode-print-templates', [BarcodePrintTemplateController::class, 'store'])->name('api.v1.barcode-print-templates.store');

            // Tenant, branch and channel price books.
            Route::get('/price-books', [PriceBookController::class, 'index'])->name('api.v1.price-books.index');
            Route::post('/price-books', [PriceBookController::class, 'store'])->name('api.v1.price-books.store');
            Route::post('/price-books/{priceBook}/entries', [PriceBookController::class, 'storeEntry'])->name('api.v1.price-books.entries.store');
            Route::get('/variants/{variant}/price', [PriceBookController::class, 'resolve'])->name('api.v1.variants.price.resolve');

            // YouTube registration stays pending until a trusted provider verifier completes.
            Route::post('/products/{product}/media/youtube', [ProductMediaController::class, 'registerYouTube'])->name('api.v1.products.media.youtube');
            Route::post('/products/{product}/publish', [ProductPublicationController::class, 'publish'])->name('api.v1.products.publish');
            Route::post('/products/{product}/make-private', [ProductPublicationController::class, 'makePrivate'])->name('api.v1.products.make-private');
        });
    });

    // Unknown v1 routes stay inside the API throttle without depending on auth.
    Route::fallback(fn () => abort(404))->middleware('throttle:api')->name('api.v1.fallback');
});
