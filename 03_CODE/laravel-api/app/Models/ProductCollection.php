<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

final class ProductCollection extends Model
{
    use HasUuids, BelongsToTenant;
    protected $table = 'product_collections';
    protected $fillable = ['collection_code', 'name', 'slug', 'description', 'starts_at', 'ends_at', 'status'];
    protected function casts(): array { return ['starts_at' => 'datetime', 'ends_at' => 'datetime']; }
}
