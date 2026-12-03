<?php

namespace App\Http\Requests\Api\V1\Products;

use App\Models\Product;
use Illuminate\Foundation\Http\FormRequest;

final class GenerateVariantMatrixRequest extends FormRequest
{
    public function authorize(): bool
    {
        $product = Product::query()->find($this->route('product'));
        return $product !== null && ($this->user()?->can('manageVariants', $product) ?? false);
    }

    protected function prepareForValidation(): void
    {
        $this->merge(['idempotency_key' => $this->header('Idempotency-Key')]);
    }

    public function rules(): array
    {
        return [
            'idempotency_key' => ['required', 'string', 'min:8', 'max:120', 'regex:/^[A-Za-z0-9._:-]+$/'],
            'maximum_variants' => ['sometimes', 'integer', 'min:1', 'max:500'],
            'dimensions' => ['required', 'array', 'min:1', 'max:6'],
            'dimensions.*.attribute_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z][A-Za-z0-9_-]*$/'],
            'dimensions.*.values' => ['required', 'array', 'min:1', 'max:100'],
            'dimensions.*.values.*.code' => ['required', 'string', 'max:40', 'regex:/^[A-Za-z0-9][A-Za-z0-9._-]*$/'],
            'dimensions.*.values.*.label' => ['required', 'string', 'max:180'],
        ];
    }
}
