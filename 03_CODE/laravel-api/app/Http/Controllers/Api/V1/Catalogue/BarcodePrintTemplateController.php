<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Http\Controllers\Controller;
use App\Models\BarcodePrintTemplate;
use App\Models\Product;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

final class BarcodePrintTemplateController extends Controller
{
    public function index(): JsonResponse
    {
        $this->authorize('readBarcodes', Product::class);
        return response()->json(['data' => BarcodePrintTemplate::query()->where('status', 'active')->orderBy('name')->get()]);
    }

    public function store(Request $request): JsonResponse
    {
        $this->authorize('manageBarcodes', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'template_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('barcode_print_templates', 'template_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'], 'symbology' => ['required', 'in:ean13,upc_a,code128,qr'],
            'label_width_mm' => ['required', 'numeric', 'gt:0', 'max:300'], 'label_height_mm' => ['required', 'numeric', 'gt:0', 'max:300'],
            'layout' => ['required', 'array', 'max:30'],
            'layout.fields' => ['required', 'array', 'min:1', 'max:20'],
            'layout.fields.*' => ['required', 'in:barcode,sku,product_name,variant_name,price,brand,style_code'],
        ]);
        $template = BarcodePrintTemplate::query()->create([...$data, 'template_code' => strtoupper($data['template_code'])]);
        return response()->json(['data' => $template], 201);
    }
}
