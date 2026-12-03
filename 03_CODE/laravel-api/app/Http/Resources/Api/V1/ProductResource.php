<?php

namespace App\Http\Resources\Api\V1;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class ProductResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'style_code' => $this->style_code,
            'name' => $this->name,
            'description' => $this->description,
            'category' => $this->whenLoaded('category', fn () => $this->category ? ['id' => $this->category->id, 'code' => $this->category->category_code, 'name' => $this->category->name] : null),
            'brand' => $this->whenLoaded('brand', fn () => $this->brand ? ['id' => $this->brand->id, 'code' => $this->brand->brand_code, 'name' => $this->brand->name] : null),
            'collection' => $this->whenLoaded('collection', fn () => $this->collection ? ['id' => $this->collection->id, 'code' => $this->collection->collection_code, 'name' => $this->collection->name] : null),
            'size_chart_id' => $this->size_chart_id,
            'material_code' => $this->material_code,
            'care_instructions' => $this->care_instructions,
            'default_locale' => $this->default_locale,
            'default_slug' => $this->default_slug,
            'seo_title' => $this->seo_title,
            'seo_description' => $this->seo_description,
            'status' => $this->product_status,
            'visibility' => $this->visibility,
            'public_since' => $this->public_since?->toISOString(),
            'variants_count' => $this->whenCounted('variants'),
            'variants' => $this->whenLoaded('variants', fn () => $this->variants->map(fn ($variant) => [
                'id' => $variant->id, 'sku' => $variant->sku, 'size_code' => $variant->size_code,
                'color_code' => $variant->color_code, 'attributes' => $variant->attributes,
                'attribute_values' => $variant->attributeValues->map(fn ($value) => [
                    'attribute_code' => $value->definition?->attribute_code,
                    'value_code' => $value->value_code, 'value_label' => $value->value_label,
                ])->values(), 'status' => $variant->variant_status,
            ])->values()),
            'media' => $this->whenLoaded('media', fn () => $this->media->map(fn ($media) => [
                'id' => $media->id, 'type' => $media->media_type, 'source' => $media->source_type,
                'sort_order' => $media->sort_order, 'is_primary' => $media->is_primary,
                'processing_status' => $media->processing_status, 'duration_seconds' => $media->duration_seconds,
                'width' => $media->width, 'height' => $media->height, 'youtube_url' => $media->youtube_url,
            ])->values()),
            'localizations' => $this->whenLoaded('localizations', fn () => $this->localizations->map(fn ($l) => [
                'locale' => $l->locale, 'name' => $l->name, 'description' => $l->description,
                'slug' => $l->slug, 'seo_title' => $l->seo_title, 'seo_description' => $l->seo_description,
            ])->values()),
            'created_at' => $this->created_at?->toISOString(),
            'updated_at' => $this->updated_at?->toISOString(),
        ];
    }
}
