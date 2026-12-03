<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class StockLocation extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = ['branch_id', 'location_code', 'location_type', 'is_sellable', 'status'];

    protected function casts(): array
    {
        return ['is_sellable' => 'boolean'];
    }
}
