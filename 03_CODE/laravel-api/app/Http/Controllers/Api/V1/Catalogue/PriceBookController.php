<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Actions\Catalogue\AddPriceBookEntry;
use App\Actions\Catalogue\ResolveVariantPrice;
use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Catalogue\StorePriceBookEntryRequest;
use App\Http\Requests\Api\V1\Catalogue\StorePriceBookRequest;
use App\Models\PriceBook;
use App\Models\Product;
use App\Models\ProductVariant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

final class PriceBookController extends Controller
{
    public function index(): JsonResponse
    {
        $this->authorize('readPrices', Product::class);
        return response()->json(['data' => PriceBook::query()->withCount('entries')->orderBy('book_code')->paginate(100)->items()]);
    }

    public function store(StorePriceBookRequest $request): JsonResponse
    {
        $this->authorize('managePrices', Product::class);
        $data = $request->validated();
        $scope = $data['scope_type'];
        $valid = match ($scope) {
            'tenant' => empty($data['branch_id']) && empty($data['channel_code']),
            'branch' => ! empty($data['branch_id']) && empty($data['channel_code']),
            'channel' => empty($data['branch_id']) && ! empty($data['channel_code']),
            'branch_channel' => ! empty($data['branch_id']) && ! empty($data['channel_code']),
            default => false,
        };
        if (! $valid) throw ValidationException::withMessages(['scope_type' => ['branch_id and channel_code must match the selected scope_type.']]);
        $book = PriceBook::query()->create([...$data, 'book_code' => strtoupper($data['book_code']), 'status' => 'active']);
        return response()->json(['data' => $book], 201);
    }

    public function storeEntry(StorePriceBookEntryRequest $request, string $priceBook, AddPriceBookEntry $action): JsonResponse
    {
        $this->authorize('managePrices', Product::class);
        $book = PriceBook::query()->findOrFail($priceBook);
        $entry = $action->execute($book, $request->validated(), (string) $request->user()->getAuthIdentifier());
        return response()->json(['data' => $entry], 201);
    }

    public function resolve(Request $request, string $variant, ResolveVariantPrice $resolver): JsonResponse
    {
        $this->authorize('readPrices', Product::class);
        $data = $request->validate([
            'price_type' => ['required', 'in:retail,wholesale,mrp,list,sale,promotion'],
            'branch_id' => ['nullable', 'uuid'], 'channel_code' => ['nullable', 'in:pos,tenant_storefront,marketplace,wholesale'],
            'at' => ['nullable', 'date'],
        ]);
        $record = ProductVariant::query()->findOrFail($variant);
        $this->authorize('view', $record->product ?? Product::query()->findOrFail($record->product_id));
        return response()->json(['data' => $resolver->execute($record, $data['price_type'], $data['branch_id'] ?? null, $data['channel_code'] ?? null, $data['at'] ?? null)]);
    }
}
