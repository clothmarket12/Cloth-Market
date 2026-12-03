<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Product extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = [
        'style_code', 'name', 'description', 'product_status', 'visibility', 'created_by',
        'category_id', 'brand_id', 'collection_id', 'size_chart_id', 'material_code',
        'care_instructions', 'default_locale', 'default_slug', 'seo_title', 'seo_description',
    ];

    public function variants(): HasMany { return $this->hasMany(ProductVariant::class); }
    public function media(): HasMany { return $this->hasMany(ProductMedia::class)->orderBy('sort_order'); }
    public function localizations(): HasMany { return $this->hasMany(ProductLocalization::class); }
    public function category(): BelongsTo { return $this->belongsTo(ProductCategory::class, 'category_id'); }
    public function brand(): BelongsTo { return $this->belongsTo(ProductBrand::class, 'brand_id'); }
    public function collection(): BelongsTo { return $this->belongsTo(ProductCollection::class, 'collection_id'); }
    public function sizeChart(): BelongsTo { return $this->belongsTo(ProductSizeChart::class, 'size_chart_id'); }
    public function channelListings(): HasMany { return $this->hasMany(ProductChannelListing::class); }
}
