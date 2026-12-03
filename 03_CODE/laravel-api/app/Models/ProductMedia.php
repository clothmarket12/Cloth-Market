<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ProductMedia extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = [
        'product_id', 'variant_id', 'media_type', 'source_type', 'object_key', 'youtube_video_id',
        'duration_seconds', 'width', 'height', 'sort_order', 'is_primary', 'processing_status',
        'mime_type', 'byte_size', 'checksum_sha256', 'storage_provider', 'youtube_url', 'validated_at', 'error_code', 'created_by',
    ];
    protected function casts(): array { return ['is_primary' => 'boolean', 'validated_at' => 'datetime']; }
    public function product(): BelongsTo { return $this->belongsTo(Product::class); }
    public function variant(): BelongsTo { return $this->belongsTo(ProductVariant::class); }
}
