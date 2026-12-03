<?php

namespace App\Http\Controllers\Api\V1;

use App\Actions\Catalogue\CreateProduct;
use App\Actions\Catalogue\UpdateProduct;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Products\StoreProductRequest;
use App\Http\Requests\Api\V1\Products\UpdateProductRequest;
use App\Http\Resources\Api\V1\ProductResource;
use App\Models\Product;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

class ProductController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        $this->authorize('viewAny', Product::class);
        $filters = $request->validate([
            'q' => ['nullable', 'string', 'max:120'],
            'category_id' => ['nullable', 'uuid'],
            'brand_id' => ['nullable', 'uuid'],
            'collection_id' => ['nullable', 'uuid'],
            'status' => ['nullable', 'in:draft,active,archived'],
            'visibility' => ['nullable', 'in:private,public'],
        ]);
        $query = Product::query()->with(['category', 'brand', 'collection'])->withCount('variants')->latest();
        if (! empty($filters['q'])) {
            $term = trim($filters['q']);
            $query->where(fn ($q) => $q->where('name', 'ilike', '%'.$term.'%')->orWhere('style_code', 'ilike', '%'.$term.'%')
                ->orWhereHas('variants', fn ($v) => $v->where('sku', 'ilike', '%'.$term.'%')));
        }
        foreach (['category_id', 'brand_id', 'collection_id'] as $field) {
            if (! empty($filters[$field])) $query->where($field, $filters[$field]);
        }
        if (! empty($filters['status'])) $query->where('product_status', $filters['status']);
        if (! empty($filters['visibility'])) $query->where('visibility', $filters['visibility']);
        return ProductResource::collection($query->paginate(min(100, max(1, (int) $request->query('per_page', 25)))));
    }

    public function store(StoreProductRequest $request, CreateProduct $action): JsonResponse
    {
        $product = $action->execute($request->validated(), (string) $request->user()->getAuthIdentifier());
        return (new ProductResource($product->load(['category', 'brand', 'collection'])))->response()->setStatusCode(201);
    }

    public function show(string $product): ProductResource
    {
        $record = Product::query()->with(['category', 'brand', 'collection', 'sizeChart.rows', 'variants.attributeValues.definition', 'media', 'localizations'])->withCount('variants')->findOrFail($product);
        $this->authorize('view', $record);
        return new ProductResource($record);
    }

    public function update(UpdateProductRequest $request, string $product, UpdateProduct $action): ProductResource
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('update', $record);
        $updated = $action->execute($record, $request->validated());
        return new ProductResource($updated->load(['category', 'brand', 'collection']));
    }
}
