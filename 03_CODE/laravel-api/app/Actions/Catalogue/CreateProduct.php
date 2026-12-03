<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

final class CreateProduct
{
    public function execute(array $data, string $userId): Product
    {
        return DB::transaction(function () use ($data, $userId): Product {
            $product = Product::query()->create([
                'style_code' => strtoupper(trim($data['style_code'])),
                'name' => trim($data['name']),
                'description' => $data['description'] ?? null,
                'category_id' => $data['category_id'] ?? null,
                'brand_id' => $data['brand_id'] ?? null,
                'collection_id' => $data['collection_id'] ?? null,
                'size_chart_id' => $data['size_chart_id'] ?? null,
                'material_code' => isset($data['material_code']) ? strtoupper(trim($data['material_code'])) : null,
                'care_instructions' => $data['care_instructions'] ?? null,
                'default_locale' => $data['default_locale'] ?? 'en',
                'default_slug' => $data['default_slug'] ?? null,
                'seo_title' => $data['seo_title'] ?? null,
                'seo_description' => $data['seo_description'] ?? null,
                'product_status' => 'draft',
                'visibility' => 'private',
                'created_by' => $userId,
            ]);
            if (! empty($data['default_slug'])) {
                $product->localizations()->create([
                    'locale' => $product->default_locale,
                    'name' => $product->name,
                    'description' => $product->description,
                    'slug' => $data['default_slug'],
                    'seo_title' => $data['seo_title'] ?? null,
                    'seo_description' => $data['seo_description'] ?? null,
                ]);
            }
            return $product;
        }, attempts: 3);
    }
}
