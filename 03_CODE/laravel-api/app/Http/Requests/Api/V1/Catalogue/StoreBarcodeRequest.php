<?php

namespace App\Http\Requests\Api\V1\Catalogue;

use Illuminate\Foundation\Http\FormRequest;

final class StoreBarcodeRequest extends FormRequest
{
    public function authorize(): bool { return $this->user()?->can('manageBarcodes', \App\Models\Product::class) ?? false; }
    public function rules(): array
    {
        return [
            'barcode_value' => ['required', 'string', 'min:4', 'max:128'],
            'barcode_kind' => ['required', 'in:internal,external,alias'],
            'symbology' => ['required', 'in:ean13,upc_a,code128,qr,unknown'],
            'is_primary' => ['sometimes', 'boolean'],
        ];
    }
}
