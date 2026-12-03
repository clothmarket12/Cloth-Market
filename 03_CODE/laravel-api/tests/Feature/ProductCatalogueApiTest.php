<?php

namespace Tests\Feature;

use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

final class ProductCatalogueApiTest extends TestCase
{
    use DatabaseTransactions;

    public function test_owner_can_create_product_generate_variants_assign_barcode_and_resolve_price(): void
    {
        $user = User::query()->create([
            'name' => 'Catalogue owner', 'email' => 'catalogue-'.Str::uuid().'@example.test', 'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        $tenant = Tenant::query()->create([
            'country_code' => 'PK', 'tenant_slug' => 'catalogue-'.Str::lower(Str::random(12)),
            'display_name' => 'Catalogue tenant', 'status' => 'active',
        ]);
        TenantMembership::query()->create([
            'tenant_id' => $tenant->id, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'owner',
        ]);
        $token = $user->createToken('catalogue-test')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenant->id];

        $category = $this->withHeaders($headers)->postJson('/api/v1/categories', [
            'category_code' => 'TSHIRT', 'name' => 'T-Shirts', 'slug' => 't-shirts',
        ])->assertCreated()->json('data.id');

        $product = $this->withHeaders($headers)->postJson('/api/v1/products', [
            'style_code' => 'CLH-TEE-01', 'name' => 'ClothHub Basic Tee', 'category_id' => $category,
            'default_locale' => 'en', 'default_slug' => 'clothhub-basic-tee',
        ])->assertCreated()->assertJsonPath('data.visibility', 'private')->json('data.id');

        $this->withHeaders($headers)->postJson('/api/v1/catalogue/bootstrap-apparel-attributes')
            ->assertOk()->assertJsonCount(6, 'data');

        $matrix = $this->withHeaders($headers)->postJson('/api/v1/products/'.$product.'/variants/matrix', [
            'dimensions' => [
                ['attribute_code' => 'SIZE', 'values' => [
                    ['code' => 'S', 'label' => 'Small'], ['code' => 'M', 'label' => 'Medium'],
                ]],
                ['attribute_code' => 'COLOR', 'values' => [
                    ['code' => 'BLK', 'label' => 'Black'], ['code' => 'WHT', 'label' => 'White'],
                ]],
            ],
        ])->assertCreated()->assertJsonCount(4, 'data');
        $variantId = $matrix->json('data.0.id');

        $this->withHeaders($headers)->postJson('/api/v1/variants/'.$variantId.'/barcodes', [
            'barcode_value' => '4006381333931', 'barcode_kind' => 'external', 'symbology' => 'ean13', 'is_primary' => true,
        ])->assertCreated()->assertJsonPath('data.is_primary', true);

        $priceBook = $this->withHeaders($headers)->postJson('/api/v1/price-books', [
            'book_code' => 'RETAIL-PKR', 'name' => 'Retail PKR', 'price_type' => 'retail',
            'currency_code' => 'PKR', 'scope_type' => 'tenant',
        ])->assertCreated()->json('data.id');

        $this->withHeaders($headers)->postJson('/api/v1/price-books/'.$priceBook.'/entries', [
            'variant_id' => $variantId, 'amount' => '2499.0000', 'valid_from' => now()->subMinute()->toISOString(),
        ])->assertCreated();

        $this->withHeaders($headers)->getJson('/api/v1/variants/'.$variantId.'/price?price_type=retail&channel_code=pos')
            ->assertOk()->assertJsonPath('data.currency', 'PKR')->assertJsonPath('data.amount', '2499.0000');

        $this->withHeaders($headers)->patchJson('/api/v1/products/'.$product, ['name' => 'ClothHub Basic Cotton Tee'])
            ->assertOk()->assertJsonPath('data.name', 'ClothHub Basic Cotton Tee');

        $this->withHeaders($headers)->getJson('/api/v1/products/'.$product)
            ->assertOk()->assertJsonPath('data.variants_count', 4);

        // SYS5-LAR-004: publication is fail-closed AND not yet available — no media
        // ingestion worker exists, so the endpoint must return 501 (never publish)
        // until trusted media verification is implemented. PublishProduct keeps its
        // fail-closed ready-media checks for when the worker lands.
        $this->withHeaders($headers)->postJson('/api/v1/products/'.$product.'/publish')
            ->assertStatus(501)->assertJsonPath('error.code', 'not_yet_available');
    }

    public function test_catalogue_endpoints_are_denied_to_a_member_without_catalogue_permissions(): void
    {
        $user = User::query()->create([
            'name' => 'No catalogue role', 'email' => 'no-catalogue-'.Str::uuid().'@example.test', 'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        $tenant = Tenant::query()->create([
            'country_code' => 'PK', 'tenant_slug' => 'no-catalogue-'.Str::lower(Str::random(12)),
            'display_name' => 'Restricted catalogue tenant', 'status' => 'active',
        ]);
        TenantMembership::query()->create([
            'tenant_id' => $tenant->id, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'member',
        ]);
        $token = $user->createToken('no-catalogue-test')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenant->id];

        $this->withHeaders($headers)->getJson('/api/v1/categories')->assertForbidden();
        $this->withHeaders($headers)->postJson('/api/v1/catalogue/bootstrap-apparel-attributes')->assertForbidden();
        $this->withHeaders($headers)->postJson('/api/v1/price-books', [
            'book_code' => 'RETAIL', 'name' => 'Retail', 'price_type' => 'retail',
            'currency_code' => 'PKR', 'scope_type' => 'tenant',
        ])->assertForbidden();
    }
    public function test_read_only_catalogue_member_cannot_write_prices_or_read_barcodes_without_specific_permissions(): void
    {
        config()->set('clothhub_permissions.roles.catalogue_reader', [
            'scope' => 'tenant',
            'permissions' => ['catalogue.products.read', 'catalogue.variants.read', 'catalogue.prices.read'],
        ]);

        $user = User::query()->create([
            'name' => 'Catalogue reader', 'email' => 'catalogue-reader-'.Str::uuid().'@example.test', 'password' => 'test-password',
        ]);
        $user->markEmailAsVerified();
        $tenant = Tenant::query()->create([
            'country_code' => 'PK', 'tenant_slug' => 'catalogue-reader-'.Str::lower(Str::random(12)),
            'display_name' => 'Catalogue reader tenant', 'status' => 'active',
        ]);
        TenantMembership::query()->create([
            'tenant_id' => $tenant->id, 'user_id' => $user->id, 'status' => 'active', 'role_key' => 'catalogue_reader',
        ]);

        $productId = (string) Str::uuid();
        $variantId = (string) Str::uuid();
        $priceBookId = (string) Str::uuid();
        DB::table('products')->insert([
            'id' => $productId, 'tenant_id' => $tenant->id, 'style_code' => 'READ-ONLY-01',
            'name' => 'Read Only Product', 'product_status' => 'draft', 'visibility' => 'private',
            'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('product_variants')->insert([
            'id' => $variantId, 'tenant_id' => $tenant->id, 'product_id' => $productId,
            'sku' => 'READ-ONLY-01-STD', 'attributes' => json_encode(['SIZE' => 'STD']),
            'variant_status' => 'active', 'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('price_books')->insert([
            'id' => $priceBookId, 'tenant_id' => $tenant->id, 'book_code' => 'READ-ONLY-RETAIL',
            'name' => 'Read Only Retail', 'price_type' => 'retail', 'currency_code' => 'PKR',
            'scope_type' => 'tenant', 'priority' => 0, 'status' => 'active',
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $token = $user->createToken('catalogue-reader-test')->plainTextToken;
        $headers = ['Authorization' => 'Bearer '.$token, 'X-Tenant-ID' => $tenant->id];

        $this->withHeaders($headers)->getJson('/api/v1/variants/'.$variantId.'/barcodes')->assertForbidden();
        $this->withHeaders($headers)->postJson('/api/v1/price-books', [
            'book_code' => 'UNAUTHORIZED', 'name' => 'Unauthorized', 'price_type' => 'retail',
            'currency_code' => 'PKR', 'scope_type' => 'tenant',
        ])->assertForbidden();
        $this->withHeaders($headers)->postJson('/api/v1/price-books/'.$priceBookId.'/entries', [
            'variant_id' => $variantId, 'amount' => '1500.0000', 'valid_from' => now()->subMinute()->toISOString(),
        ])->assertForbidden();
    }

}
