<?php

namespace App\Actions\Catalogue;

use App\Models\PriceBook;
use App\Models\PriceBookEntry;
use App\Models\ProductVariant;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Illuminate\Validation\ValidationException;

final class AddPriceBookEntry
{
    public function execute(PriceBook $book, array $data, string $userId): PriceBookEntry
    {
        try {
            return DB::transaction(function () use ($book, $data, $userId): PriceBookEntry {
                $locked = PriceBook::query()->lockForUpdate()->findOrFail($book->getKey());
                abort_unless($locked->status === 'active', 409, 'Only active price books accept price entries.');
                $variant = ProductVariant::query()->findOrFail($data['variant_id']);
                if ($locked->starts_at && now()->parse($data['valid_from'])->lt($locked->starts_at)) {
                    throw ValidationException::withMessages(['valid_from' => ['The entry starts before its price book.']]);
                }
                if ($locked->ends_at && (! isset($data['valid_until']) || now()->parse($data['valid_until'])->gt($locked->ends_at))) {
                    throw ValidationException::withMessages(['valid_until' => ['The entry ends after its price book.']]);
                }
                return PriceBookEntry::query()->create([
                    'price_book_id' => $locked->getKey(),
                    'variant_id' => $variant->getKey(),
                    'amount' => $data['amount'],
                    'compare_at_amount' => $data['compare_at_amount'] ?? null,
                    'valid_from' => $data['valid_from'],
                    'valid_until' => $data['valid_until'] ?? null,
                    'created_by' => $userId,
                ]);
            }, attempts: 3);
        } catch (QueryException $exception) {
            $sqlState = (string) ($exception->errorInfo[0] ?? $exception->getCode());
            if ($sqlState === '23P01') {
                throw new ConflictHttpException('An effective price already exists for this variant and price book during the requested period.', $exception);
            }
            throw $exception;
        }
    }
}
