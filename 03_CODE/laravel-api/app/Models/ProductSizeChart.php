<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

final class ProductSizeChart extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['chart_code', 'name', 'unit_code', 'fit_type', 'status'];
    public function rows(): HasMany { return $this->hasMany(ProductSizeChartRow::class, 'size_chart_id')->orderBy('sort_order'); }
}
