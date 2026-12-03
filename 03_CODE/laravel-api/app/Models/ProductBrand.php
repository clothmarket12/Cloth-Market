<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

final class ProductBrand extends Model
{
    use HasUuids, BelongsToTenant;
    protected $table = 'product_brands';
    protected $fillable = ['brand_code', 'name', 'slug', 'description', 'status'];
}
