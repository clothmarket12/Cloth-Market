<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

final class ProductChannelListing extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['product_id', 'channel_code', 'listing_status', 'review_note', 'reviewed_by', 'reviewed_at'];
    protected function casts(): array { return ['reviewed_at' => 'datetime']; }
}
