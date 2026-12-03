<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

final class ProductBarcode extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['variant_id', 'barcode_value', 'normalized_value', 'barcode_kind', 'symbology', 'is_primary', 'retired_at'];
    protected function casts(): array { return ['is_primary' => 'boolean', 'retired_at' => 'datetime']; }
    public function variant(): BelongsTo { return $this->belongsTo(ProductVariant::class); }
}
