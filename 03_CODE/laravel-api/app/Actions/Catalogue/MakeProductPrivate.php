<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use Illuminate\Support\Facades\DB;

final class MakeProductPrivate
{
    public function execute(Product $product): Product
    {
        return DB::transaction(function () use ($product): Product {
            $locked = Product::query()->lockForUpdate()->findOrFail($product->getKey());
            $locked->forceFill(['visibility' => 'private'])->save();
            $locked->channelListings()->update(['listing_status' => 'hidden']);
            return $locked->refresh();
        }, attempts: 3);
    }
}
