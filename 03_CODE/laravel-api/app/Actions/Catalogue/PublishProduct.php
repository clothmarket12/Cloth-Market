<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

final class PublishProduct
{
    public function execute(Product $product): Product
    {
        return DB::transaction(function () use ($product): Product {
            $locked = Product::query()->lockForUpdate()->findOrFail($product->getKey());
            if ($locked->product_status === 'archived') {
                throw ValidationException::withMessages(['product_status' => ['An archived product cannot be published.']]);
            }
            if (trim((string) $locked->default_slug) === '') {
                throw ValidationException::withMessages(['default_slug' => ['A public slug is required before publication.']]);
            }
            $activeVariants = $locked->variants()->where('variant_status', 'active')->pluck('id')->all();
            if ($activeVariants === []) {
                throw ValidationException::withMessages(['variants' => ['At least one active sellable SKU is required before publication.']]);
            }
            $pricedVariants = DB::table('price_book_entries as entry')
                ->join('price_books as book', function ($join): void {
                    $join->on('book.id', '=', 'entry.price_book_id')->on('book.tenant_id', '=', 'entry.tenant_id');
                })
                ->where('entry.tenant_id', $locked->tenant_id)
                ->whereIn('entry.variant_id', $activeVariants)
                ->where('book.price_type', 'retail')->where('book.scope_type', 'tenant')->where('book.status', 'active')
                ->where('entry.valid_from', '<=', now())
                ->where(function ($query): void { $query->whereNull('entry.valid_until')->orWhere('entry.valid_until', '>', now()); })
                ->where(function ($query): void { $query->whereNull('book.starts_at')->orWhere('book.starts_at', '<=', now()); })
                ->where(function ($query): void { $query->whereNull('book.ends_at')->orWhere('book.ends_at', '>', now()); })
                ->distinct()->pluck('entry.variant_id')->all();
            $unpriced = array_values(array_diff($activeVariants, $pricedVariants));
            if ($unpriced !== []) {
                throw ValidationException::withMessages(['prices' => ['Every active SKU requires a current tenant-level retail price before publication.']]);
            }
            $primaryImage = $locked->media()->where('media_type', 'image')->where('is_primary', true)->where('processing_status', 'ready')->exists();
            $compliantVideo = $locked->media()->whereIn('media_type', ['uploaded_video', 'youtube'])
                ->where('processing_status', 'ready')->whereBetween('duration_seconds', [15, 60])->exists();
            if (! $primaryImage) {
                throw ValidationException::withMessages(['media' => ['A processed primary image is required before public publication.']]);
            }
            if (! $compliantVideo) {
                throw ValidationException::withMessages(['media' => ['A validated 15–60 second product video is required before public publication.']]);
            }

            $locked->forceFill([
                'product_status' => 'active',
                'visibility' => 'public',
                'public_since' => $locked->public_since ?? now(),
            ])->save();

            // Approval is channel-specific. This action requests listing; it never grants
            // marketplace eligibility or entitlement on its own.
            foreach (['tenant_storefront', 'marketplace'] as $channel) {
                $locked->channelListings()->updateOrCreate(
                    ['channel_code' => $channel],
                    ['listing_status' => 'requested', 'review_note' => null, 'reviewed_by' => null, 'reviewed_at' => null]
                );
            }

            return $locked->refresh();
        }, attempts: 3);
    }
}
