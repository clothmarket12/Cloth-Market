<?php

namespace App\Actions\Catalogue;

use App\Models\PriceBookEntry;
use App\Models\ProductVariant;
use App\Support\Tenancy\TenantContext;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

final class ResolveVariantPrice
{
    public function execute(ProductVariant $variant, string $priceType, ?string $branchId, ?string $channelCode, ?string $at = null): array
    {
        $tenantId = app(TenantContext::class)->id();
        $instant = $at ? now()->parse($at) : now();
        if ($branchId !== null) {
            $branchExists = DB::table('branches')->where('tenant_id', $tenantId)->where('id', $branchId)->exists();
            abort_unless($branchExists, 422, 'Branch does not belong to the active tenant.');
        }

        $query = PriceBookEntry::query()->select('price_book_entries.*')
            ->join('price_books', function ($join): void {
                $join->on('price_books.id', '=', 'price_book_entries.price_book_id')
                    ->on('price_books.tenant_id', '=', 'price_book_entries.tenant_id');
            })
            ->where('price_book_entries.variant_id', $variant->getKey())
            ->where('price_books.price_type', $priceType)
            ->where('price_books.status', 'active')
            ->where('price_book_entries.valid_from', '<=', $instant)
            ->where(function ($q) use ($instant): void {
                $q->whereNull('price_book_entries.valid_until')->orWhere('price_book_entries.valid_until', '>', $instant);
            })
            ->where(function ($q) use ($instant): void {
                $q->whereNull('price_books.starts_at')->orWhere('price_books.starts_at', '<=', $instant);
            })
            ->where(function ($q) use ($instant): void {
                $q->whereNull('price_books.ends_at')->orWhere('price_books.ends_at', '>', $instant);
            })
            ->where(function ($q) use ($branchId, $channelCode): void {
                $q->where(function ($inner): void { $inner->where('price_books.scope_type', 'tenant'); });
                if ($branchId !== null) {
                    $q->orWhere(function ($inner) use ($branchId): void {
                        $inner->where('price_books.scope_type', 'branch')->where('price_books.branch_id', $branchId);
                    });
                }
                if ($channelCode !== null) {
                    $q->orWhere(function ($inner) use ($channelCode): void {
                        $inner->where('price_books.scope_type', 'channel')->where('price_books.channel_code', $channelCode);
                    });
                }
                if ($branchId !== null && $channelCode !== null) {
                    $q->orWhere(function ($inner) use ($branchId, $channelCode): void {
                        $inner->where('price_books.scope_type', 'branch_channel')
                            ->where('price_books.branch_id', $branchId)
                            ->where('price_books.channel_code', $channelCode);
                    });
                }
            })
            ->orderByRaw("CASE price_books.scope_type WHEN 'branch_channel' THEN 4 WHEN 'branch' THEN 3 WHEN 'channel' THEN 2 ELSE 1 END DESC")
            ->orderByDesc('price_books.priority')
            ->orderByDesc('price_book_entries.valid_from');

        $entry = $query->first();
        if ($entry === null) {
            throw new NotFoundHttpException('No active price is configured for this SKU and context.');
        }
        $book = DB::table('price_books')->where('tenant_id', $tenantId)->where('id', $entry->price_book_id)->first();
        return [
            'variant_id' => $variant->getKey(),
            'sku' => $variant->sku,
            'price_book_id' => $entry->price_book_id,
            'price_type' => $book->price_type,
            'currency' => $book->currency_code,
            'amount' => $entry->amount,
            'compare_at_amount' => $entry->compare_at_amount,
            'valid_from' => $entry->valid_from?->toISOString(),
            'valid_until' => $entry->valid_until?->toISOString(),
            'resolved_at' => $instant->toISOString(),
        ];
    }
}
