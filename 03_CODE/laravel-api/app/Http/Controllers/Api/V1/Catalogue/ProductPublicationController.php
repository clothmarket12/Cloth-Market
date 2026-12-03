<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Actions\Catalogue\MakeProductPrivate;
use App\Actions\Catalogue\PublishProduct;
use App\Http\Controllers\Controller;
use App\Http\Resources\Api\V1\ProductResource;
use App\Models\Product;

final class ProductPublicationController extends Controller
{
    /**
     * SYS5-LAR-004: publication is NOT YET AVAILABLE. It requires media whose
     * processing_status is 'ready', but no media ingestion/verification worker
     * exists yet, so every request would fail closed anyway. Until that worker
     * is implemented and approved, the endpoint deliberately returns 501
     * instead of presenting a working publish flow. The fail-closed checks in
     * PublishProduct remain in place for when the worker lands.
     */
    public function publish(string $product, PublishProduct $action): \Illuminate\Http\JsonResponse
    {
        return response()->json([
            'error' => [
                'code' => 'not_yet_available',
                'message' => 'Product publication is not yet available: no media ingestion worker exists to produce ready media. This endpoint is fail-closed until media verification is implemented.',
            ],
        ], 501);
    }

    public function makePrivate(string $product, MakeProductPrivate $action): ProductResource
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('publish', $record);
        return new ProductResource($action->execute($record));
    }
}
