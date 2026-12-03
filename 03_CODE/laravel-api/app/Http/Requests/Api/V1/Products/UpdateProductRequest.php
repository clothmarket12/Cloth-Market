<?php

namespace App\Http\Requests\Api\V1\Products;

use App\Models\Product;
use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

final class UpdateProductRequest extends FormRequest
{
    public function authorize(): bool
    {
        $product = Product::query()->find($this->route('product'));
        return $product !== null && ($this->user()?->can('update', $product) ?? false);
    }

    protected function prepareForValidation(): void
    {
        if ($this->has('style_code')) {
            $this->merge(['style_code' => strtoupper(trim((string) $this->input('style_code')))]);
        }
    }

    public function rules(): array
    {
        $tenantId = app(TenantContext::class)->id();
        $tenantExists = static fn (string $table) => Rule::exists($table, 'id')->where(fn ($query) => $query->where('tenant_id', $tenantId));
        return [
            'style_code' => ['sometimes', 'required', 'string', 'max:80', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('products', 'style_code')->where(fn ($query) => $query->where('tenant_id', $tenantId))->ignore($this->route('product'), 'id')],
            'name' => ['sometimes', 'required', 'string', 'max:180'],
            'description' => ['nullable', 'string', 'max:10000'],
            'category_id' => ['nullable', 'uuid', $tenantExists('product_categories')],
            'brand_id' => ['nullable', 'uuid', $tenantExists('product_brands')],
            'collection_id' => ['nullable', 'uuid', $tenantExists('product_collections')],
            'size_chart_id' => ['nullable', 'uuid', $tenantExists('product_size_charts')],
            'material_code' => ['nullable', 'string', 'max:80'],
            'care_instructions' => ['nullable', 'string', 'max:5000'],
            'default_locale' => ['sometimes', 'string', 'regex:/^[a-z]{2,3}(?:-[A-Z]{2})?$/', 'max:12'],
            'default_slug' => ['nullable', 'string', 'max:180', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', Rule::unique('products', 'default_slug')->where(fn ($query) => $query->where('tenant_id', $tenantId)->where('default_locale', $this->input('default_locale', 'en')))->ignore($this->route('product'), 'id')],
            'seo_title' => ['nullable', 'string', 'max:180'],
            'seo_description' => ['nullable', 'string', 'max:320'],
            'locale' => ['sometimes', 'string', 'regex:/^[a-z]{2,3}(?:-[A-Z]{2})?$/', 'max:12'],
            'localized_name' => ['required_with:locale', 'string', 'max:180'],
            'localized_description' => ['nullable', 'string', 'max:10000'],
            'localized_slug' => ['required_with:locale', 'string', 'max:180', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', Rule::unique('product_localizations', 'slug')->where(fn ($query) => $query->where('tenant_id', $tenantId)->where('locale', $this->input('locale')))],
        ];
    }
}
