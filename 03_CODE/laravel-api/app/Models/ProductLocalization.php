<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

final class ProductLocalization extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['product_id', 'locale', 'name', 'description', 'slug', 'seo_title', 'seo_description'];
    public function product(): BelongsTo { return $this->belongsTo(Product::class); }
}
