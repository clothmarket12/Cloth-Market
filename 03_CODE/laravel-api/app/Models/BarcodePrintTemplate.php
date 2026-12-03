<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

final class BarcodePrintTemplate extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['template_code', 'name', 'symbology', 'label_width_mm', 'label_height_mm', 'layout', 'status'];
    protected function casts(): array { return ['label_width_mm' => 'decimal:2', 'label_height_mm' => 'decimal:2', 'layout' => 'array']; }
}
