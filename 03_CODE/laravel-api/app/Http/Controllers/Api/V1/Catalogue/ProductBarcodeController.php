<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\Catalogue\StoreBarcodeRequest;
use App\Models\Product;
use App\Models\ProductBarcode;
use App\Models\ProductVariant;
use Illuminate\Database\QueryException;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Illuminate\Validation\ValidationException;

final class ProductBarcodeController extends Controller
{
    public function index(string $variant): JsonResponse
    {
        $this->authorize('readBarcodes', Product::class);
        $record = ProductVariant::query()->with('product')->findOrFail($variant);
        $this->authorize('view', $record->product);
        return response()->json(['data' => $record->barcodes()->whereNull('retired_at')->orderByDesc('is_primary')->get()]);
    }

    public function store(StoreBarcodeRequest $request, string $variant): JsonResponse
    {
        $record = ProductVariant::query()->with('product')->findOrFail($variant);
        $this->authorize('manageBarcodes', Product::class);
        abort_if($record->variant_status !== 'active', 409, 'Only active variants can receive barcodes.');
        $value = trim($request->validated('barcode_value'));
        $normalized = strtoupper((string) preg_replace('/\s+/', '', $value));
        $symbology = $request->validated('symbology');
        $this->validateBarcode($normalized, $symbology);

        try {
            $barcode = DB::transaction(function () use ($record, $request, $value, $normalized, $symbology): ProductBarcode {
                // The parent row serializes concurrent primary-barcode changes for this SKU.
                $lockedVariant = ProductVariant::query()->lockForUpdate()->findOrFail($record->getKey());
                $isPrimary = (bool) $request->validated('is_primary', false);
                if ($isPrimary) {
                    ProductBarcode::query()->where('variant_id', $lockedVariant->getKey())->whereNull('retired_at')->update(['is_primary' => false]);
                }
                return ProductBarcode::query()->create([
                    'variant_id' => $lockedVariant->getKey(), 'barcode_value' => $value, 'normalized_value' => $normalized,
                    'barcode_kind' => $request->validated('barcode_kind'), 'symbology' => $symbology, 'is_primary' => $isPrimary,
                ]);
            }, attempts: 3);
        } catch (QueryException $exception) {
            if ((string) ($exception->errorInfo[0] ?? $exception->getCode()) === '23505') {
                throw new ConflictHttpException('This barcode is already assigned in the active tenant.', $exception);
            }
            throw $exception;
        }
        return response()->json(['data' => $barcode], 201);
    }

    public function retire(string $variant, string $barcode): JsonResponse
    {
        $record = ProductVariant::query()->with('product')->findOrFail($variant);
        $this->authorize('manageBarcodes', Product::class);
        DB::transaction(function () use ($record, $barcode): void {
            ProductVariant::query()->lockForUpdate()->findOrFail($record->getKey());
            $barcodeRecord = ProductBarcode::query()->where('variant_id', $record->getKey())->findOrFail($barcode);
            $barcodeRecord->forceFill(['retired_at' => now(), 'is_primary' => false])->save();
        }, attempts: 3);
        return response()->json(['status' => 'retired']);
    }

    private function validateBarcode(string $value, string $symbology): void
    {
        if ($symbology === 'ean13' && ! $this->validGs1($value, 13)) {
            throw ValidationException::withMessages(['barcode_value' => ['EAN-13 must contain 13 digits and a valid GS1 check digit.']]);
        }
        if ($symbology === 'upc_a' && ! $this->validGs1($value, 12)) {
            throw ValidationException::withMessages(['barcode_value' => ['UPC-A must contain 12 digits and a valid GS1 check digit.']]);
        }
        if (in_array($symbology, ['code128', 'qr'], true) && $value === '') {
            throw ValidationException::withMessages(['barcode_value' => ['Barcode value cannot be blank.']]);
        }
    }

    private function validGs1(string $value, int $length): bool
    {
        if (! preg_match('/^\d{'.$length.'}$/', $value)) return false;
        $sum = 0;
        for ($index = 0; $index < $length - 1; $index++) {
            $distanceFromRight = ($length - 1) - $index;
            $sum += (int) $value[$index] * ($distanceFromRight % 2 === 1 ? 3 : 1);
        }
        return ((10 - ($sum % 10)) % 10) === (int) $value[$length - 1];
    }
}
