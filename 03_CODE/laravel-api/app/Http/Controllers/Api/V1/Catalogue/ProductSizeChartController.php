<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Http\Controllers\Controller;
use App\Models\Product;
use App\Models\ProductSizeChart;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

final class ProductSizeChartController extends Controller
{
    public function index(): JsonResponse
    {
        $this->authorize('readTaxonomy', Product::class);
        return response()->json(['data' => ProductSizeChart::query()->with('rows')->where('status', 'active')->orderBy('name')->paginate(100)->items()]);
    }

    public function store(Request $request): JsonResponse
    {
        $this->authorize('manageTaxonomy', Product::class);
        $tenantId = app(\App\Support\Tenancy\TenantContext::class)->id();
        $data = $request->validate([
            'chart_code' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_size_charts', 'chart_code')->where(fn ($q) => $q->where('tenant_id', $tenantId))],
            'name' => ['required', 'string', 'max:120'], 'unit_code' => ['required', 'in:mm,cm,in'],
            'fit_type' => ['nullable', 'string', 'max:40'],
        ]);
        $chart = ProductSizeChart::query()->create([...$data, 'chart_code' => strtoupper($data['chart_code'])]);
        return response()->json(['data' => $chart], 201);
    }

    public function storeRow(Request $request, string $sizeChart): JsonResponse
    {
        $this->authorize('manageTaxonomy', Product::class);
        $chart = ProductSizeChart::query()->findOrFail($sizeChart);
        $data = $request->validate([
            'size_code' => ['required', 'string', 'max:40', 'regex:/^[A-Za-z0-9._-]+$/', Rule::unique('product_size_chart_rows', 'size_code')->where(fn ($q) => $q->where('tenant_id', $chart->tenant_id)->where('size_chart_id', $chart->getKey()))],
            'display_label' => ['required', 'string', 'max:80'], 'sort_order' => ['sometimes', 'integer', 'min:0', 'max:100000'],
            'measurements' => ['required', 'array', 'min:1', 'max:50'],
            'measurements.*' => ['required', 'numeric', 'min:0', 'max:10000'],
        ]);
        $row = $chart->rows()->create([...$data, 'size_code' => strtoupper($data['size_code'])]);
        return response()->json(['data' => $row], 201);
    }
}
