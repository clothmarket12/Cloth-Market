<?php

namespace App\Http\Requests\Api\V1\Catalogue;

use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

final class StorePriceBookEntryRequest extends FormRequest
{
    public function authorize(): bool { return $this->user()?->can('managePrices', \App\Models\Product::class) ?? false; }
    public function rules(): array
    {
        $tenantId = app(TenantContext::class)->id();
        return [
            'variant_id' => ['required', 'uuid', Rule::exists('product_variants', 'id')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'amount' => ['required', 'numeric', 'min:0', 'max:999999999999.9999', 'decimal:0,4'],
            'compare_at_amount' => ['nullable', 'numeric', 'gte:amount', 'decimal:0,4'],
            'valid_from' => ['required', 'date'],
            'valid_until' => ['nullable', 'date', 'after:valid_from'],
        ];
    }
}
