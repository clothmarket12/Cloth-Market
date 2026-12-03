<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class ProductVariant extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = ['product_id', 'sku', 'size_code', 'color_code', 'attributes', 'variant_status'];
    protected function casts(): array { return ['attributes' => 'array']; }
    public function product(): BelongsTo { return $this->belongsTo(Product::class); }
    public function attributeValues(): HasMany { return $this->hasMany(ProductVariantAttributeValue::class, 'variant_id'); }
    public function barcodes(): HasMany { return $this->hasMany(ProductBarcode::class, 'variant_id'); }
    public function priceEntries(): HasMany { return $this->hasMany(PriceBookEntry::class, 'variant_id'); }
}
