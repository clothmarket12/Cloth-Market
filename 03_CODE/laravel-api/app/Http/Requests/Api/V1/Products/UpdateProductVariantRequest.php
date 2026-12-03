<?php

namespace App\Http\Requests\Api\V1\Products;

use App\Models\ProductVariant;
use Illuminate\Foundation\Http\FormRequest;

final class UpdateProductVariantRequest extends FormRequest
{
    public function authorize(): bool
    {
        $variant = ProductVariant::query()->with('product')->find($this->route('variant'));
        return $variant !== null && ($this->user()?->can('manageVariants', $variant->product) ?? false);
    }

    public function rules(): array
    {
        return [
            'size_code' => ['sometimes', 'nullable', 'string', 'max:40'],
            'color_code' => ['sometimes', 'nullable', 'string', 'max:40'],
            'variant_status' => ['sometimes', 'in:active,archived,retired'],
        ];
    }
}
