<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

final class ProductSizeChartRow extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['size_chart_id', 'size_code', 'display_label', 'sort_order', 'measurements'];
    protected function casts(): array { return ['measurements' => 'array']; }
    public function chart(): BelongsTo { return $this->belongsTo(ProductSizeChart::class, 'size_chart_id'); }
}
