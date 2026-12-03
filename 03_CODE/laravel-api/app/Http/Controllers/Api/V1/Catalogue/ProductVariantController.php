<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Actions\Catalogue\CreateProductVariant;
use App\Actions\Catalogue\GenerateVariantMatrix;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Products\GenerateVariantMatrixRequest;
use App\Http\Requests\Api\V1\Products\StoreProductVariantRequest;
use App\Http\Requests\Api\V1\Products\UpdateProductVariantRequest;
use App\Models\Product;
use App\Models\ProductVariant;
use Illuminate\Http\JsonResponse;

final class ProductVariantController extends Controller
{
    public function index(string $product): JsonResponse
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('view', $record);
        $rows = ProductVariant::query()->with('attributeValues.definition')->where('product_id', $record->getKey())->orderBy('sku')->paginate(100);
        return response()->json(['data' => $rows->items(), 'meta' => ['current_page' => $rows->currentPage(), 'last_page' => $rows->lastPage()]]);
    }

    public function store(StoreProductVariantRequest $request, string $product, CreateProductVariant $action): JsonResponse
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('manageVariants', $record);
        $variant = $action->execute($record, $request->validated());
        return response()->json(['data' => $variant], 201);
    }

    public function matrix(GenerateVariantMatrixRequest $request, string $product, GenerateVariantMatrix $action): JsonResponse
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('manageVariants', $record);
        $result = $action->execute($record, $request->validated(), (string) $request->user()->getAuthIdentifier(), $request->validated('idempotency_key'));
        return response()->json(['data' => $result['variants'], 'meta' => ['idempotent_replay' => $result['idempotent_replay']]], $result['idempotent_replay'] ? 200 : 201);
    }

    public function update(UpdateProductVariantRequest $request, string $variant): JsonResponse
    {
        $record = ProductVariant::query()->with('product')->findOrFail($variant);
        $this->authorize('manageVariants', $record->product);
        abort_if($record->variant_status === 'retired', 409, 'A retired SKU cannot be modified.');
        $data = $request->validated();
        // SKU and attribute identity are immutable after creation to protect inventory, price, barcode and history.
        $record->fill($data)->save();
        return response()->json(['data' => $record->refresh()]);
    }
}
