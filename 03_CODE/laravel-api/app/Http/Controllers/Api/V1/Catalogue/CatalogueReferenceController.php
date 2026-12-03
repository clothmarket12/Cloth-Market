<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Http\Controllers\Controller;
use App\Models\Product;
use App\Models\ProductAttributeDefinition;
use App\Models\ProductBrand;
use App\Models\ProductCategory;
use App\Models\ProductCollection;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

final class CatalogueReferenceController extends Controller
{
    public function categories(Request $request): JsonResponse
    {
        $this->authorize('readTaxonomy', Product::class);
        $rows = ProductCategory::query()->where('status', 'active')->orderBy('sort_order')->orderBy('name')->paginate(100);
        return response()->json(['data' => $rows->items(), 'meta' => ['current_page' => $rows->currentPage(), 'last_page' => $rows->lastPage()]]);
    }

    public function storeCategory(Request $request): JsonResponse
    {
        $this->authorize('manageTaxonomy', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'parent_id' => ['nullable', 'uuid', Rule::exists('product_categories', 'id')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'category_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_categories', 'category_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'], 'slug' => ['required', 'string', 'max:160', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', Rule::unique('product_categories', 'slug')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'description' => ['nullable', 'string', 'max:3000'], 'sort_order' => ['sometimes', 'integer', 'min:0', 'max:100000'],
        ]);
        $row = ProductCategory::query()->create([...$data, 'category_code' => strtoupper($data['category_code'])]);
        return response()->json(['data' => $row], 201);
    }

    public function brands(): JsonResponse
    {
        $this->authorize('readTaxonomy', Product::class);
        return response()->json(['data' => ProductBrand::query()->where('status', 'active')->orderBy('name')->get()]);
    }

    public function storeBrand(Request $request): JsonResponse
    {
        $this->authorize('manageTaxonomy', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'brand_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_brands', 'brand_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'], 'slug' => ['required', 'string', 'max:160', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', Rule::unique('product_brands', 'slug')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'description' => ['nullable', 'string', 'max:3000'],
        ]);
        $row = ProductBrand::query()->create([...$data, 'brand_code' => strtoupper($data['brand_code'])]);
        return response()->json(['data' => $row], 201);
    }

    public function collections(): JsonResponse
    {
        $this->authorize('readTaxonomy', Product::class);
        return response()->json(['data' => ProductCollection::query()->where('status', 'active')->orderBy('name')->get()]);
    }

    public function storeCollection(Request $request): JsonResponse
    {
        $this->authorize('manageTaxonomy', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'collection_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_collections', 'collection_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'], 'slug' => ['required', 'string', 'max:160', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', Rule::unique('product_collections', 'slug')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'description' => ['nullable', 'string', 'max:3000'], 'starts_at' => ['nullable', 'date'], 'ends_at' => ['nullable', 'date', 'after:starts_at'],
        ]);
        $row = ProductCollection::query()->create([...$data, 'collection_code' => strtoupper($data['collection_code'])]);
        return response()->json(['data' => $row], 201);
    }

    public function bootstrapApparelAttributes(): JsonResponse
    {
        $this->authorize('manageAttributes', Product::class);
        $defaults = [
            'SIZE' => 'Size', 'COLOR' => 'Color', 'FIT' => 'Fit',
            'FABRIC' => 'Fabric', 'PATTERN' => 'Pattern', 'SEASON' => 'Season',
        ];
        $created = [];
        foreach ($defaults as $code => $label) {
            $created[] = ProductAttributeDefinition::query()->firstOrCreate(
                ['attribute_code' => $code],
                ['label' => $label, 'applies_to' => 'variant', 'value_type' => 'text',
                 'allowed_values' => [], 'is_required' => false, 'is_filterable' => true,
                 'is_variant_dimension' => true, 'status' => 'active']
            );
        }
        return response()->json(['data' => $created]);
    }

    public function attributes(): JsonResponse
    {
        $this->authorize('readTaxonomy', Product::class);
        return response()->json(['data' => ProductAttributeDefinition::query()->where('status', 'active')->orderBy('attribute_code')->get()]);
    }

    public function storeAttribute(Request $request): JsonResponse
    {
        $this->authorize('manageAttributes', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'attribute_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z][A-Za-z0-9_-]*$/', Rule::unique('product_attribute_definitions', 'attribute_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'label' => ['required', 'string', 'max:120'],
            'value_type' => ['required', 'in:text,number,boolean,enum'],
            'allowed_values' => ['nullable', 'array', 'max:200'],
            'allowed_values.*.code' => ['required_if:value_type,enum', 'string', 'max:40'],
            'allowed_values.*.label' => ['required_if:value_type,enum', 'string', 'max:100'],
            'is_required' => ['sometimes', 'boolean'], 'is_filterable' => ['sometimes', 'boolean'],
            'is_variant_dimension' => ['sometimes', 'boolean'],
        ]);
        if ($data['value_type'] === 'enum' && empty($data['allowed_values'])) {
            abort(422, 'Enum attributes require an allowed_values vocabulary.');
        }
        $row = ProductAttributeDefinition::query()->create([
            ...$data, 'attribute_code' => strtoupper($data['attribute_code']),
            'applies_to' => 'variant', 'is_variant_dimension' => $data['is_variant_dimension'] ?? false,
        ]);
        return response()->json(['data' => $row], 201);
    }
}
