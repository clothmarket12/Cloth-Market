<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Arr;

final class UpdateProduct
{
    public function execute(Product $product, array $data): Product
    {
        return DB::transaction(function () use ($product, $data): Product {
            $locked = Product::query()->lockForUpdate()->findOrFail($product->getKey());
            if ($locked->visibility === 'public' && array_key_exists('style_code', $data) && $data['style_code'] !== $locked->style_code) {
                abort(409, 'Style code cannot be changed after publication.');
            }
            $productData = Arr::except($data, ['locale', 'localized_name', 'localized_description', 'localized_slug']);
            $locked->fill($productData);
            $locked->save();
            if (isset($data['locale'])) {
                $locked->localizations()->updateOrCreate(
                    ['locale' => $data['locale']],
                    [
                        'name' => $data['localized_name'] ?? $locked->name,
                        'description' => $data['localized_description'] ?? $locked->description,
                        'slug' => $data['localized_slug'],
                        'seo_title' => $data['seo_title'] ?? null,
                        'seo_description' => $data['seo_description'] ?? null,
                    ]
                );
            } elseif (array_key_exists('default_slug', $data) && $data['default_slug']) {
                $locked->localizations()->updateOrCreate(
                    ['locale' => $locked->default_locale],
                    ['name' => $locked->name, 'description' => $locked->description, 'slug' => $data['default_slug'],
                     'seo_title' => $data['seo_title'] ?? $locked->seo_title, 'seo_description' => $data['seo_description'] ?? $locked->seo_description]
                );
            }
            return $locked->refresh();
        }, attempts: 3);
    }
}
