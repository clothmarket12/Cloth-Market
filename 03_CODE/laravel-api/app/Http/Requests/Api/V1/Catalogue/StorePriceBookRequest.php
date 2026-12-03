<?php

namespace App\Http\Requests\Api\V1\Catalogue;

use App\Support\Tenancy\TenantContext;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

final class StorePriceBookRequest extends FormRequest
{
    public function authorize(): bool { return $this->user()?->can('managePrices', \App\Models\Product::class) ?? false; }
    public function rules(): array
    {
        $tenantId = app(TenantContext::class)->id();
        return [
            'book_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('price_books', 'book_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'],
            'price_type' => ['required', 'in:retail,wholesale,mrp,list,sale,promotion'],
            'currency_code' => ['required', 'string', 'size:3', Rule::in(array_values(config('clothhub.country_currency', ['PK' => 'PKR'])) )],
            'scope_type' => ['required', 'in:tenant,branch,channel,branch_channel'],
            'branch_id' => ['nullable', 'uuid', Rule::exists('branches', 'id')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'channel_code' => ['nullable', 'string', 'max:32', 'in:pos,tenant_storefront,marketplace,wholesale'],
            'priority' => ['sometimes', 'integer', 'min:-1000', 'max:1000'],
            'starts_at' => ['nullable', 'date'],
            'ends_at' => ['nullable', 'date', 'after:starts_at'],
        ];
    }
}
