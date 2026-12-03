<?php

namespace App\Http\Requests\Api\V1\Products;

use App\Models\Product;
use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

final class StoreProductVariantRequest extends FormRequest
{
    public function authorize(): bool
    {
        $product = Product::query()->find($this->route('product'));
        return $product !== null && ($this->user()?->can('manageVariants', $product) ?? false);
    }

    public function rules(): array
    {
        $tenantId = app(TenantContext::class)->id();
        return [
            'sku' => ['required', 'string', 'max:100', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_variants', 'sku')->where(fn ($query) => $query->where('tenant_id', $tenantId))],
            'size_code' => ['nullable', 'string', 'max:40'],
            'color_code' => ['nullable', 'string', 'max:40'],
            'attributes' => ['nullable', 'array', 'max:12'],
            'attributes.*.code' => ['required_with:attributes', 'string', 'max:40'],
            'attributes.*.label' => ['required_with:attributes', 'string', 'max:180'],
        ];
    }
}
